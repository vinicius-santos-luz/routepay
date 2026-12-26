import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { IntegrationSafetyError } from "../tests/integration/postgres-target.ts";
import { requireIsolatedMigrationTarget } from "../tests/integration/member-contract.ts";
import {
  DatabaseTargetError,
  MigrationConfirmationError,
  parseMigrationDatabaseTarget,
  requireMigrationConfirmation,
} from "../src/server/db/target-policy.ts";
import {
  MigrationSafetyError,
  readMigrations,
} from "../src/server/db/migrations.ts";
import { runMigrationConnection } from "./migration-connection.mts";

async function main() {
  const command = process.argv[2];
  if (command !== "target" && command !== "migrate") {
    throw new MigrationSafetyError("Use db:target ou db:migrate.");
  }
  const target = parseMigrationDatabaseTarget(
    process.env.MIGRATION_DATABASE_URL,
  );
  const isolatedFlags = process.argv
    .slice(3)
    .filter((value) => value.startsWith("--isolated-test="));
  if (isolatedFlags.length > 1)
    throw new MigrationSafetyError("Confirmação de cluster ambígua.");
  const isolated = isolatedFlags[0]?.slice("--isolated-test=".length);
  if (isolated !== undefined) requireIsolatedMigrationTarget(target, isolated);
  if (command === "migrate" && target.port === 5433 && isolated === undefined)
    throw new MigrationSafetyError(
      "A porta de testes exige --isolated-test=18/routepay_test.",
    );
  const migrations = await readMigrations(
    fileURLToPath(new URL("../db/migrations", import.meta.url)),
  );
  console.log(
    JSON.stringify(
      {
        host: target.host,
        port: target.port,
        database: target.database,
        user: target.user,
        migrations: migrations.map((migration) => migration.name),
      },
      null,
      2,
    ),
  );
  if (command === "target") return; // No connection and no SQL in this command.

  const confirmation = process.argv
    .slice(3)
    .find((value) => value.startsWith("--confirm-local="))
    ?.slice("--confirm-local=".length);
  requireMigrationConfirmation(target, confirmation);
  const client = new Client({
    connectionString: target.connectionString,
    connectionTimeoutMillis: 2000,
    statement_timeout: 10000,
    query_timeout: 15000,
  });
  const applied = await runMigrationConnection(
    client,
    target,
    confirmation,
    migrations,
    isolated,
  );
  console.log(
    applied.length
      ? `Migrations aplicadas: ${applied.join(", ")}`
      : "Banco local já atualizado.",
  );
}

main().catch((error: unknown) => {
  // Only our own validation errors are safe to display. Driver errors can contain secrets.
  console.error(
    error instanceof MigrationSafetyError ||
      error instanceof DatabaseTargetError ||
      error instanceof IntegrationSafetyError ||
      error instanceof MigrationConfirmationError
      ? error.message
      : "Não foi possível executar a operação no PostgreSQL local do RoutePay. Nenhum detalhe de conexão foi registrado.",
  );
  process.exitCode = 1;
});
