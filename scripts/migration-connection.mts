import type { Client } from "pg";
import {
  identityQuery,
  verifyIdentity,
} from "../tests/integration/postgres-target.ts";
import {
  clusterProofQuery,
  verifyClusterProof,
  requireIsolatedMigrationTarget,
} from "../tests/integration/member-contract.ts";
import {
  requireMigrationConfirmation,
  type MigrationDatabaseTarget,
} from "../src/server/db/target-policy.ts";
import {
  applyLocalMigrations,
  MigrationSafetyError,
  type Migration,
  type MigrationConnection,
} from "../src/server/db/migrations.ts";

export type MigrationOutcome =
  "BEFORE_COMMIT" | "COMMIT_UNKNOWN" | "COMMIT_CONFIRMED";
export class MigrationConnectionFailure extends MigrationSafetyError {
  readonly outcome: MigrationOutcome;
  constructor(outcome: MigrationOutcome) {
    super(
      outcome === "COMMIT_UNKNOWN"
        ? "Resposta do COMMIT indisponível; resultado potencialmente incerto. Não repita a operação sem conferir o histórico."
        : outcome === "COMMIT_CONFIRMED"
          ? "COMMIT confirmado, mas o encerramento da conexão falhou. Não repita a migration; confira o histórico."
          : "Falha de conexão antes de confirmar COMMIT. O rollback pode não ter sido confirmado; confira o histórico antes de tentar novamente.",
    );
    this.outcome = outcome;
  }
}

/** Caller owns the Client. Observe it before connect until end actually settles. */
export async function runMigrationConnection(
  client: Pick<Client, "connect" | "query" | "end" | "on" | "removeListener">,
  target: MigrationDatabaseTarget,
  confirmation: string | undefined,
  migrations: Migration[],
  isolated?: string,
  apply: typeof applyLocalMigrations = applyLocalMigrations,
): Promise<string[]> {
  requireMigrationConfirmation(target, confirmation);
  if (isolated !== undefined) requireIsolatedMigrationTarget(target, isolated);
  if (target.port === 5433 && isolated === undefined)
    throw new MigrationSafetyError(
      "A porta de testes exige --isolated-test=18/routepay_test.",
    );
  let outcome: MigrationOutcome = "BEFORE_COMMIT";
  let lost: MigrationConnectionFailure | undefined;
  const failure = Promise.withResolvers<never>();
  void failure.promise.catch(() => {});
  const onError = () => {
    lost ??= new MigrationConnectionFailure(outcome);
    failure.reject(lost);
  };
  client.on("error", onError);
  async function observed<T>(work: () => Promise<T>): Promise<T> {
    if (lost) throw lost;
    const result = await Promise.race([work(), failure.promise]);
    if (lost) throw lost;
    return result;
  }
  const connection: MigrationConnection = {
    query: async (sql, values) => {
      if (lost) throw lost;
      if (sql === "COMMIT") outcome = "COMMIT_UNKNOWN";
      try {
        const result = await observed(() => client.query(sql, values));
        if (sql === "COMMIT") outcome = "COMMIT_CONFIRMED";
        return result;
      } catch (error) {
        if (lost) throw lost;
        if (sql === "COMMIT") throw new MigrationConnectionFailure(outcome);
        throw error;
      }
    },
  };
  let result: string[] = [];
  let failed = false;
  let original: unknown;
  try {
    await observed(() => client.connect());
    if (isolated !== undefined) {
      // Same observed connection is passed to applyLocalMigrations below.
      verifyIdentity(
        (await connection.query(identityQuery)).rows[0],
        "routepay_migrator",
      );
      verifyClusterProof((await connection.query(clusterProofQuery)).rows[0]);
    }
    result = await observed(() =>
      apply(connection, target, confirmation, migrations),
    );
  } catch (error) {
    failed = true;
    original = lost ?? error;
  } finally {
    // Do not race end against the failure signal: the listener must survive shutdown.
    try {
      await client.end();
    } catch {
      if (!failed) {
        failed = true;
        original = new MigrationConnectionFailure(outcome);
      }
    } finally {
      client.removeListener("error", onError);
    }
  }
  if (failed) throw original;
  if (lost) throw lost;
  return result;
}
