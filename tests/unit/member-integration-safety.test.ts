import { describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EventEmitter } from "node:events";
const { pool } = vi.hoisted(() => ({ pool: vi.fn() }));
vi.mock("pg", () => ({ Pool: pool }));
vi.mock("server-only", () => ({}));
import { runMemberIntegration } from "../integration/members";
import { memberConnectionOptions } from "../integration/member-runtime";
import {
  memberCommand,
  requireTestCredentials,
  requireIsolatedMigrationTarget,
  verifyClusterProof,
  verifyMigrationHistory,
  migrationChecksums,
  safeFailureCode,
  validateMemberReport,
  fixtureId,
  fixtureUserLabels,
} from "../integration/member-contract";

const credentials = {
  app: "synthetic-app-test-only",
  migrator: "synthetic-migrator-test-only",
};
const runId = "11111111-1111-4111-8111-111111111111";
const actual = {
  database: "routepay_dev",
  role: "routepay_app",
  login_role: "routepay_app",
  address: "127.0.0.1",
  port: 5433,
  version: 180006,
  cluster: "18/routepay_test",
  owner: "routepay_migrator",
  encoding: "UTF8",
  standard_strings: "on",
  superuser: false,
  bypassrls: false,
  createdb: false,
  createrole: false,
  replication: false,
  pid: 1234,
};
const target = {
  host: "127.0.0.1",
  port: 5433,
  database: "routepay_dev",
  user: "routepay_migrator",
};

describe("barreiras 0003 offline, sem Pool real", () => {
  it.each([
    { port: 5432 },
    { host: "10.0.0.1" },
    { host: "localhost" },
    { database: "another_db" },
    { user: "routepay_app" },
    { user: "postgres" },
  ])("rejeita configuração de migration divergente, caso %#", (change) => {
    expect(() =>
      requireIsolatedMigrationTarget(
        { ...target, ...change },
        "18/routepay_test",
      ),
    ).toThrow();
  });
  it("aceita somente cluster correto e prova postmaster sem reinício pendente", () => {
    expect(() =>
      requireIsolatedMigrationTarget(target, "18/routepay_test"),
    ).not.toThrow();
    expect(() => requireIsolatedMigrationTarget(target, "18/main")).toThrow();
    expect(() =>
      verifyClusterProof({
        name: "cluster_name",
        context: "postmaster",
        pending_restart: false,
      }),
    ).not.toThrow();
    for (const proof of [
      undefined,
      {},
      { name: "cluster_name", context: "user", pending_restart: false },
      { name: "cluster_name", context: "postmaster", pending_restart: true },
    ])
      expect(() => verifyClusterProof(proof)).toThrow();
  });
  it.each([
    undefined,
    null,
    {},
    { app: "", migrator: "x" },
    { app: "x" },
    { app: 1, migrator: "x" },
    { ...credentials, extra: "private" },
  ])("recusa credenciais ausentes ou payload divergente, caso %#", (value) =>
    expect(() => requireTestCredentials(value)).toThrow(),
  );
  it("não usa DATABASE_URL nem configurações de pg como fallback", async () => {
    vi.stubEnv("DATABASE_URL", "postgresql://unrelated@10.0.0.1:5432/other");
    try {
      await expect(runMemberIntegration(undefined)).rejects.toThrow();
      expect(pool).not.toHaveBeenCalled();
      const config = memberConnectionOptions(
        "routepay_app",
        credentials,
        `rp3-${runId}`,
      );
      expect(config).toMatchObject({
        host: "127.0.0.1",
        port: 5433,
        database: "routepay_dev",
        user: "routepay_app",
        password: credentials.app,
        ssl: false,
      });
      expect(config).not.toHaveProperty("connectionString");
      expect(() =>
        memberConnectionOptions(
          "postgres" as never,
          credentials,
          `rp3-${runId}`,
        ),
      ).toThrow();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each(
    [
      [],
      ["--listen"],
      ["--listen", "--confirm-isolated=18/main"],
      ["--listen", "--confirm-isolated=18/routepay_test", "--host=remote"],
      ["--self-check", "--database=other"],
    ].map((args) => ({ args })),
  )("recusa argumentos ambíguos ou não autorizados, caso %#", ({ args }) =>
    expect(() => memberCommand(args)).toThrow(),
  );
  it("separa before/after/suite sem modo de migration", () => {
    expect(
      memberCommand([
        "--preflight-before",
        "--confirm-isolated=18/routepay_test",
      ]).phase,
    ).toBe("before");
    expect(
      memberCommand([
        "--preflight-after",
        "--confirm-isolated=18/routepay_test",
      ]).phase,
    ).toBe("after");
    expect(
      memberCommand(["--listen", "--confirm-isolated=18/routepay_test"]).phase,
    ).toBe("suite");
    expect(() =>
      memberCommand(["--migrate", "--confirm-isolated=18/routepay_test"]),
    ).toThrow();
  });
  it("exige histórico exato, hashes fixados e 0003 ausente/presente conforme fase", () => {
    const rows = Object.entries(migrationChecksums).map(([name, checksum]) => ({
      name,
      checksum,
    }));
    expect(() =>
      verifyMigrationHistory(rows.slice(0, 2), "before"),
    ).not.toThrow();
    expect(() => verifyMigrationHistory(rows, "after")).not.toThrow();
    expect(() => verifyMigrationHistory(rows, "before")).toThrow();
    expect(() => verifyMigrationHistory(rows.slice(0, 2), "suite")).toThrow();
    expect(() =>
      verifyMigrationHistory(
        [{ ...rows[0], checksum: "altered" }, rows[1]!],
        "before",
      ),
    ).toThrow();
  });
  it("reserva UUIDs por execução/alias e não reaproveita namespace anterior", () => {
    const ids = fixtureUserLabels.map((label) =>
      fixtureId(runId, `user:${label}`),
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(
      ids.every((id) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          id,
        ),
      ),
    ).toBe(true);
    expect(fixtureId(runId, "user:ownerA")).toBe(
      fixtureId(runId, "user:ownerA"),
    );
    expect(fixtureId(runId, "user:ownerA")).not.toBe(
      fixtureId("22222222-2222-4222-8222-222222222222", "user:ownerA"),
    );
  });
  it("abortar antes da execução deixa todos os cenários pendentes e não constrói Pool", async () => {
    const report = await runMemberIntegration(
      credentials,
      "suite",
      AbortSignal.abort(),
    );
    expect(pool).not.toHaveBeenCalled();
    expect(report.results).toHaveLength(66);
    expect(report.results.every((r) => r.status === "PENDENTE")).toBe(true);
    expect(report.totals.passed).toBe(0);
    expect(report.migrationsExecuted).toBe(false);
    expect(report.realInvitationAcceptanceReady).toBe(false);
  });
  it.each([
    { port: 5432 },
    { address: "10.0.0.1" },
    { address: null },
    { cluster: "18/main" },
    { cluster: null },
    { database: "other" },
    { role: "routepay_migrator" },
    { login_role: "routepay_migrator" },
    { owner: "other" },
    { version: 170006 },
    { version: "180006" },
  ])(
    "identidade SQL simulada divergente interrompe antes de BEGIN/fixtures, caso %#",
    async (change) => {
      const events = new EventEmitter();
      const query = vi.fn(async () => ({ rows: [{ ...actual, ...change }] }));
      const release = vi.fn();
      const client = Object.assign(events, { query, release });
      pool.mockImplementation(function () {
        return {
          connect: async () => client,
          on: vi.fn(),
          end: async () => {},
        };
      });
      const report = await runMemberIntegration(credentials);
      expect(report.conclusion).toBe("BLOQUEADA");
      expect(report.results[0]).toMatchObject({
        status: "REPROVADO",
        codes: ["TARGET_MISMATCH"],
      });
      expect(query.mock.calls).toHaveLength(1);
      expect(release).toHaveBeenCalledWith(true);
      expect(report.leftovers.inspected).toBe(false);
    },
  );
  it("recusa prova de cluster ausente antes de qualquer escrita", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [actual] })
      .mockResolvedValueOnce({ rows: [] });
    const release = vi.fn();
    const client = Object.assign(new EventEmitter(), { query, release });
    pool.mockImplementation(function () {
      return { connect: async () => client, on: vi.fn(), end: async () => {} };
    });
    const report = await runMemberIntegration(credentials);
    expect(report.results[0]?.codes).toEqual(["TARGET_MISMATCH"]);
    expect(query).toHaveBeenCalledTimes(2);
    expect(
      query.mock.calls
        .flat()
        .some(
          (value) =>
            typeof value === "string" &&
            /BEGIN|INSERT|UPDATE|DELETE/.test(value),
        ),
    ).toBe(false);
    expect(release).toHaveBeenCalledWith(true);
  });
  it.each(["before", "after"] as const)(
    "a fase %s abortada não abre conexão e preserva contagem",
    async (phase) => {
      const report = await runMemberIntegration(
        credentials,
        phase,
        AbortSignal.abort(),
      );
      expect(report.results).toHaveLength(phase === "before" ? 2 : 3);
      expect(report.totals.pending).toBe(report.results.length);
      expect(pool).not.toHaveBeenCalled();
    },
  );
  it("redige erros e recusa campos sensíveis em qualquer nível do relatório", async () => {
    expect(safeFailureCode(new Error("private-password-and-token"))).toBe(
      "UNEXPECTED",
    );
    expect(safeFailureCode({ code: "SECRET", message: "private" })).toBe(
      "UNEXPECTED",
    );
    expect(safeFailureCode({ code: "23505" })).toBe("23505");
    const report = await runMemberIntegration(
      credentials,
      "suite",
      AbortSignal.abort(),
    );
    const ids = report.results.map((r) => r.id);
    expect(JSON.stringify(report).includes(credentials.app)).toBe(false);
    expect(JSON.stringify(report).includes("example.invalid")).toBe(false);
    for (const mutate of [
      (copy: typeof report) => Object.assign(copy, { token: "private" }),
      (copy: typeof report) =>
        Object.assign(copy.results[0]!, { message: "private" }),
      (copy: typeof report) =>
        Object.assign(copy.results[0]!.metrics, { rows: "private" }),
      (copy: typeof report) =>
        Object.assign(copy.identities, [
          { role: "person@example.invalid", version: 180006 },
        ]),
      (copy: typeof report) => {
        copy.limits = ["private"];
      },
    ]) {
      const copy = structuredClone(report);
      mutate(copy);
      expect(() => validateMemberReport(copy, ids)).toThrow();
    }
  });
});

describe("CLI offline e separação do executor oficial", () => {
  const script = fileURLToPath(
    new URL("../../scripts/test-organization-members.mts", import.meta.url),
  );
  it("self-check importa módulos reais sem sockets, credenciais ou conexão", () => {
    const result = spawnSync(
      process.execPath,
      [
        "--experimental-transform-types",
        "--conditions=react-server",
        script,
        "--self-check",
      ],
      {
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "test",
          NODE_NO_WARNINGS: "1",
          DATABASE_URL: "invalid-ignored-value",
        },
        encoding: "utf8",
        timeout: 10000,
      },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("nenhuma credencial");
    expect(result.stderr).toBe("");
  });
  it("CLI bloqueia execução sem confirmação antes de abrir canal", () => {
    const result = spawnSync(
      process.execPath,
      ["--experimental-transform-types", script, "--listen"],
      {
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "test",
          NODE_NO_WARNINGS: "1",
        },
        encoding: "utf8",
        timeout: 5000,
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).not.toContain("postgresql://");
  });
  it("o código da suíte nunca importa/aplica migrations ou contém DDL destrutivo", () => {
    const source = readFileSync(
      new URL("../integration/members.ts", import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(
      /applyLocalMigrations|process\.env|DROP TABLE|ALTER TABLE|CREATE TABLE|TRUNCATE public/,
    );
    const connection = readFileSync(
      new URL("../../scripts/migration-connection.mts", import.meta.url),
      "utf8",
    );
    const verification = connection.indexOf("verifyIdentity(");
    const application = connection.indexOf(
      "apply(connection, target, confirmation, migrations)",
    );
    expect(verification).toBeGreaterThanOrEqual(0);
    expect(application).toBeGreaterThanOrEqual(0);
    expect(verification).toBeLessThan(application);
  });
});
