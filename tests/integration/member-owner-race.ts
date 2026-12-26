import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import type { MemberRuntime } from "./member-runtime.ts";
import { safeFailureCode } from "./member-contract.ts";

export class OwnerRaceCleanupError extends Error {
  constructor(
    readonly code: "CLEANUP_TIMEOUT" | "CLEANUP_FAILED" = "CLEANUP_FAILED",
  ) {
    super("Encerramento do cenário concorrente não confirmado.");
  }
}
const settle = <T>(work: Promise<T>) =>
  work.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );

/** Only guarded, owned clients. Closing aborts sockets; it never queues ROLLBACK
 * ahead of a continuation. No task can issue another query once closing starts. */
export async function checkLastOwnerRace(
  rt: Pick<
    MemberRuntime,
    "guard" | "pid" | "waitBlocked" | "withClient" | "expectDisconnect"
  >,
  organization: string,
  firstOwner: string,
  secondOwner: string,
  signal: AbortSignal,
) {
  const clients: PoolClient[] = [];
  let closing = false;
  const stopped = Promise.withResolvers<never>();
  void stopped.promise.catch(() => {});
  let pending: Promise<unknown> = Promise.resolve();
  function query(client: PoolClient, sql: string, values?: unknown[]) {
    if (closing) throw new OwnerRaceCleanupError();
    signal.throwIfAborted();
    return Promise.race([client.query(sql, values), stopped.promise]);
  }
  try {
    const first = await rt.guard("routepay_migrator").connect();
    clients.push(first);
    const second = await rt.guard("routepay_migrator").connect();
    clients.push(second);
    for (const client of clients) {
      await query(client, "BEGIN ISOLATION LEVEL READ COMMITTED");
      await query(client, "SET LOCAL lock_timeout='5s'");
    }
    const lock = "SELECT id FROM public.organizations WHERE id=$1 FOR UPDATE";
    const update =
      "UPDATE public.organization_memberships SET status='SUSPENDED' WHERE organization_id=$1 AND user_id=$2";
    await query(first, lock, [organization]);
    await query(first, update, [organization, firstOwner]);
    const task = settle(
      (async () => {
        await query(second, lock, [organization]);
        await query(second, update, [organization, secondOwner]);
      })(),
    );
    pending = task;
    await rt.waitBlocked(await rt.pid(second), await rt.pid(first));
    await query(first, "COMMIT");
    assert((await task).ok);
    await assert.rejects(
      () => query(second, "COMMIT"),
      (error) => safeFailureCode(error) === "23514",
    );
    await rt.withClient("routepay_migrator", async (observer) => {
      assert.equal(
        (
          await observer.query(
            "SELECT count(*)::integer AS n FROM public.organization_memberships WHERE organization_id=$1 AND role='OWNER' AND status='ACTIVE'",
            [organization],
          )
        ).rows[0]?.n,
        1,
      );
    });
  } finally {
    closing = true;
    stopped.reject(new OwnerRaceCleanupError());
    // Destroy only the sockets of clients acquired above. This also cancels an
    // in-flight SELECT/UPDATE. An unconfirmed rollback remains a failed scenario.
    let failed = false;
    for (const client of clients) {
      try {
        rt.expectDisconnect(client);
      } catch {
        failed = true;
      }
      try {
        client.connection.stream.destroy();
      } catch {
        failed = true;
      }
    }
    await pending; // All controlled continuations settle before any release.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all(
          clients.map(async (client) => {
            try {
              await client.end();
            } catch {
              throw new OwnerRaceCleanupError();
            }
          }),
        ),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new OwnerRaceCleanupError("CLEANUP_TIMEOUT")),
            1000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timeout);
      for (const client of clients) client.release(true);
    }
    if (failed) throw new OwnerRaceCleanupError();
  }
}
