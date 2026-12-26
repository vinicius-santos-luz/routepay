import { Pool, type PoolClient, type PoolConfig } from "pg";
import {
  identityQuery,
  integrationTarget,
  verifyIdentity,
  type IntegrationRole,
  IntegrationSafetyError,
} from "./postgres-target.ts";
import {
  clusterProofQuery,
  requireTestCredentials,
  verifyClusterProof,
  type TestCredentials,
} from "./member-contract.ts";

export function memberConnectionOptions(
  role: IntegrationRole,
  credentials: unknown,
  applicationName: string,
  max = 3,
): PoolConfig {
  const checked = requireTestCredentials(credentials);
  if (
    !["routepay_app", "routepay_migrator"].includes(role) ||
    !/^rp3-[0-9a-f-]{36}$/.test(applicationName)
  )
    throw new IntegrationSafetyError();
  return {
    host: integrationTarget.host,
    port: integrationTarget.port,
    database: integrationTarget.database,
    user: role,
    password: role === "routepay_app" ? checked.app : checked.migrator,
    ssl: false,
    options: `-c search_path=public -c application_name=${applicationName}`,
    max,
    connectionTimeoutMillis: 3000,
    statement_timeout: 15000,
    query_timeout: 20000,
    idleTimeoutMillis: 1000,
  };
}

export function memberRuntime(
  credentials: TestCredentials,
  runId: string,
  signal: AbortSignal,
) {
  requireTestCredentials(credentials);
  const name = `rp3-${runId}`;
  const pools = new Map<string, Pool>();
  const active = new Set<PoolClient>();
  const expectedLoss = new WeakSet<PoolClient>();
  const backendPids = new WeakMap<PoolClient, number>();
  let unexpectedLoss = false;
  function pool(role: IntegrationRole, single = false) {
    const key = role + (single ? "-single" : "");
    let instance = pools.get(key);
    if (!instance) {
      instance = new Pool(
        memberConnectionOptions(role, credentials, name, single ? 1 : 4),
      );
      instance.on("error", () => {
        if (!signal.aborted) unexpectedLoss = true;
      });
      pools.set(key, instance);
    }
    return instance;
  }
  const guard = (role: IntegrationRole, single = false) => ({
    connect: async () => {
      signal.throwIfAborted();
      const client = await pool(role, single).connect();
      let invalid = false;
      let released = false;
      const onError = () => {
        invalid = true;
        if (!expectedLoss.has(client) && !signal.aborted) unexpectedLoss = true;
      };
      client.on("error", onError);
      active.add(client);
      const release = client.release.bind(client);
      client.release = (error?: Error | boolean) => {
        if (released) return;
        released = true;
        try {
          release(error || invalid);
        } finally {
          active.delete(client);
          client.removeListener("error", onError);
        }
      };
      try {
        const identity = verifyIdentity(
          (await client.query(identityQuery)).rows[0],
          role,
        );
        backendPids.set(client, identity.pid);
        verifyClusterProof((await client.query(clusterProofQuery)).rows[0]);
        signal.throwIfAborted();
        return client;
      } catch (error) {
        client.release(true);
        throw error;
      }
    },
  });
  async function withClient<T>(
    role: IntegrationRole,
    work: (client: PoolClient) => Promise<T>,
  ) {
    const client = await guard(role).connect();
    try {
      return await work(client);
    } finally {
      client.release(true);
    } // Raw probes never return dirty sessions to a pool.
  }
  async function begin(client: PoolClient, user?: string) {
    signal.throwIfAborted();
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    await client.query("SET LOCAL lock_timeout='5s'");
    if (user) await actor(client, user);
  }
  async function actor(client: PoolClient, user: string | null) {
    await client.query(
      "SELECT pg_catalog.set_config('routepay.user_id',$1,true)",
      [user ?? ""],
    );
  }
  async function rollback(client: PoolClient) {
    try {
      await client.query("ROLLBACK");
    } catch {
      if (!expectedLoss.has(client) && !signal.aborted) unexpectedLoss = true;
    }
  }
  async function tx<T>(
    role: IntegrationRole,
    user: string | null,
    work: (client: PoolClient) => Promise<T>,
    commit = false,
  ) {
    return withClient(role, async (client) => {
      await begin(client, user ?? undefined);
      try {
        const value = await work(client);
        if (commit) await client.query("COMMIT");
        return value;
      } finally {
        await rollback(client);
      }
    });
  }
  const pid = async (client: PoolClient) => {
    const value = backendPids.get(client);
    if (!value) throw new IntegrationSafetyError();
    return value;
  };
  async function waitBlocked(waiter: number, blocker: number) {
    return withClient("routepay_migrator", async (observer) => {
      const deadline = Date.now() + 3500;
      while (Date.now() < deadline) {
        signal.throwIfAborted();
        if (
          (
            await observer.query(
              "SELECT $2::integer = ANY(pg_catalog.pg_blocking_pids($1::integer)) AS blocked",
              [waiter, blocker],
            )
          ).rows[0]?.blocked === true
        )
          return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new IntegrationSafetyError();
    });
  }
  const abort = () => {
    for (const client of active) {
      expectedLoss.add(client);
      void client.end().catch(() => {});
    }
  };
  signal.addEventListener("abort", abort);
  return {
    name,
    guard,
    withClient,
    tx,
    begin,
    actor,
    rollback,
    pid,
    waitBlocked,
    get healthy() {
      return !unexpectedLoss && !signal.aborted;
    },
    expectDisconnect(client: PoolClient) {
      if (!active.has(client)) throw new IntegrationSafetyError();
      expectedLoss.add(client);
    },
    async terminateOwn(client: PoolClient) {
      if (!active.has(client)) throw new IntegrationSafetyError();
      const targetPid = await pid(client);
      await withClient("routepay_app", async (control) => {
        const row = (
          await control.query(
            "SELECT application_name, usename FROM pg_catalog.pg_stat_activity WHERE pid=$1 AND datname=current_database()",
            [targetPid],
          )
        ).rows[0];
        if (
          row?.application_name !== name ||
          row.usename !== "routepay_app" ||
          targetPid === (await pid(control))
        )
          throw new IntegrationSafetyError();
        expectedLoss.add(client);
        if (
          (
            await control.query(
              "SELECT pg_catalog.pg_terminate_backend($1::integer,1000::bigint) AS stopped",
              [targetPid],
            )
          ).rows[0]?.stopped !== true
        )
          throw new IntegrationSafetyError();
      });
    },
    async close() {
      signal.removeEventListener("abort", abort);
      for (const client of [...active]) {
        expectedLoss.add(client);
        await client.end().catch(() => {});
        client.release(true);
      }
      await Promise.all(
        [...pools.values()].map((instance) =>
          instance.end().catch(() => {
            unexpectedLoss = true;
          }),
        ),
      );
    },
  };
}
export type MemberRuntime = ReturnType<typeof memberRuntime>;
