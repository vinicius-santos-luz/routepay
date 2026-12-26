import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  authEnvironmentFixture,
  migrationEnvironmentFixture,
} from "../fixtures/auth";

const script = fileURLToPath(
  new URL("../../scripts/database.mts", import.meta.url),
);
// No dotenv loader; subprocesses receive only synthetic values and PATH.
function cli(
  command: "target" | "migrate",
  configuration: Record<string, string> = {},
  args: string[] = [],
) {
  return spawnSync(process.execPath, [script, command, ...args], {
    env: { PATH: process.env.PATH, NODE_ENV: "test", ...configuration },
    encoding: "utf8",
    timeout: 5000,
  });
}

describe("CLI sem credenciais reais, conexões ou migrations", () => {
  it("não recorre à credencial da aplicação quando a própria estiver ausente", () => {
    const result = cli("target", {
      DATABASE_URL: authEnvironmentFixture().DATABASE_URL,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("MIGRATION_DATABASE_URL");
    expect(result.stdout).toBe("");
  });
  it("rejeita routepay_app no executor antes de construir o cliente", () => {
    const result = cli("migrate", {
      MIGRATION_DATABASE_URL: authEnvironmentFixture().DATABASE_URL,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("MIGRATION_DATABASE_URL");
    expect(result.stdout).toBe("");
  });
  it("inspeciona o alvo sem conectar nem revelar a URI", () => {
    const result = cli("target", {
      ...migrationEnvironmentFixture(),
      DATABASE_URL: "invalid-unused-url",
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      host: "127.0.0.1",
      port: 5432,
      database: "routepay_dev",
      user: "routepay_migrator",
      migrations: [
        "0001_better_auth.sql",
        "0002_organizations.sql",
        "0003_organization_members.sql",
        "0004_block_invitation_acceptance.sql",
      ],
    });
    expect(result.stdout).not.toContain("postgresql://");
  });
  it("os scripts não carregam .env.local automaticamente", () => {
    const pkg = JSON.parse(
      readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
    );
    expect(pkg.scripts["db:target"]).toBe("node scripts/database.mts target");
    expect(pkg.scripts["db:migrate"]).toBe("node scripts/database.mts migrate");
  });
  it("recusa migration em 5433 sem confirmação explícita antes de conectar", () => {
    const result = cli("migrate", {
      MIGRATION_DATABASE_URL:
        migrationEnvironmentFixture().MIGRATION_DATABASE_URL.replace(
          ":5432",
          ":5433",
        ),
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("--isolated-test=18/routepay_test");
  });
  it.each([
    [5432, ["--isolated-test=18/routepay_test"]],
    [5433, ["--isolated-test=18/main"]],
    [
      5433,
      ["--isolated-test=18/routepay_test", "--isolated-test=18/routepay_test"],
    ],
  ] as const)(
    "recusa confirmação divergente ou ambígua em %i sem conexão",
    (port, args) => {
      const result = cli(
        "target",
        {
          MIGRATION_DATABASE_URL:
            migrationEnvironmentFixture().MIGRATION_DATABASE_URL.replace(
              ":5432",
              `:${port}`,
            ),
        },
        [...args],
      );
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).not.toContain("postgresql://");
    },
  );
  it("inspeciona o alvo isolado confirmado sem abrir conexão", () => {
    const result = cli(
      "target",
      {
        MIGRATION_DATABASE_URL:
          migrationEnvironmentFixture().MIGRATION_DATABASE_URL.replace(
            ":5432",
            ":5433",
          ),
      },
      ["--isolated-test=18/routepay_test"],
    );
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).port).toBe(5433);
  });
});
