import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  runMigrationConnection,
  MigrationConnectionFailure,
} from "../../scripts/migration-connection.mts";
import { parseMigrationDatabaseTarget } from "../../src/server/db/target-policy.ts";
import type {
  applyLocalMigrations,
  MigrationConnection,
} from "../../src/server/db/migrations.ts";
import { identityQuery } from "../integration/postgres-target.ts";
import { clusterProofQuery } from "../integration/member-contract.ts";

const isolated = "18/routepay_test";
const target = parseMigrationDatabaseTarget(
  "postgresql://routepay_migrator@127.0.0.1:5433/routepay_dev",
);
const actual = {
  database: "routepay_dev",
  role: "routepay_migrator",
  login_role: "routepay_migrator",
  address: "127.0.0.1",
  port: 5433,
  version: 180006,
  cluster: isolated,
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
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
function fixture(change: Record<string, unknown> = {}) {
  const query = vi.fn<MigrationConnection["query"]>(async (sql) => ({
    rows:
      sql === identityQuery
        ? [{ ...actual, ...change }]
        : sql === clusterProofQuery
          ? [
              {
                name: "cluster_name",
                context: "postmaster",
                pending_restart: false,
              },
            ]
          : [],
  }));
  const client = Object.assign(new EventEmitter(), {
    connect: vi.fn(async () => {}),
    query,
    end: vi.fn(async () => {}),
  });
  const driver = client as unknown as Parameters<
    typeof runMigrationConnection
  >[0];
  const apply = vi.fn<typeof applyLocalMigrations>(async (connection) => {
    await connection.query("NEXT_STAGE");
    return ["synthetic.sql"];
  });
  const run = (operation = apply, cluster: string | undefined = isolated) =>
    runMigrationConnection(
      driver,
      target,
      "routepay_dev",
      [],
      cluster,
      operation,
    );
  return { client, driver, apply, run };
}

describe("conexão oficial observada; nenhum driver ou SQL real", () => {
  it.each([
    { port: 5432 },
    { cluster: "18/main" },
    { database: "other" },
    { owner: "other" },
    { role: "routepay_app" },
    { login_role: "routepay_app" },
    { address: null },
    { version: "180006" },
  ])(
    "identidade inválida bloqueia apply antes de BEGIN, caso %#",
    async (change) => {
      const { client, apply, run } = fixture(change);
      await expect(run()).rejects.toThrow("isolamento incompatível");
      expect(apply).not.toHaveBeenCalled();
      expect(client.query).toHaveBeenCalledTimes(1);
      expect(client.end).toHaveBeenCalledOnce();
      expect(client.listenerCount("error")).toBe(0);
    },
  );
  it("identidade válida alcança a próxima etapa pela mesma conexão", async () => {
    const { client, apply, run } = fixture();
    await expect(run()).resolves.toEqual(["synthetic.sql"]);
    expect(apply).toHaveBeenCalledOnce();
    expect(client.query.mock.calls.map(([sql]) => sql)).toEqual([
      identityQuery,
      clusterProofQuery,
      "NEXT_STAGE",
    ]);
    expect(client.listenerCount("error")).toBe(0);
  });
  it("prova do cluster inválida não alcança apply", async () => {
    const { client, apply, run } = fixture();
    client.query
      .mockResolvedValueOnce({ rows: [actual] })
      .mockResolvedValueOnce({
        rows: [
          { name: "cluster_name", context: "user", pending_restart: false },
        ],
      });
    await expect(run()).rejects.toThrow("isolamento incompatível");
    expect(apply).not.toHaveBeenCalled();
  });
  it("mantém o caminho normal e as verificações delegadas ao executor", async () => {
    const { client, driver, apply } = fixture();
    const normal = parseMigrationDatabaseTarget(
      "postgresql://routepay_migrator@127.0.0.1:5432/routepay_dev",
    );
    await runMigrationConnection(
      driver,
      normal,
      "routepay_dev",
      [],
      undefined,
      apply,
    );
    expect(client.query.mock.calls.map(([sql]) => sql)).toEqual(["NEXT_STAGE"]);
    expect(apply).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.any(Function) }),
      normal,
      "routepay_dev",
      [],
    );
  });
  it("instala observação antes de connect e a remove somente depois de end", async () => {
    const { client, apply, run } = fixture();
    client.connect.mockImplementationOnce(async () => {
      expect(client.listenerCount("error")).toBe(1);
      client.emit("error", new Error("private-connect-detail"));
    });
    client.end.mockImplementationOnce(async () => {
      await tick();
      expect(client.listenerCount("error")).toBe(1);
      client.emit("error", new Error("private-end-detail"));
    });
    await expect(run()).rejects.toMatchObject({ outcome: "BEFORE_COMMIT" });
    expect(apply).not.toHaveBeenCalled();
    expect(client.query).not.toHaveBeenCalled();
    expect(client.listenerCount("error")).toBe(0);
  });
  it("evento assíncrono sem consulta pendente cancela o trabalho e bloqueia consultas futuras", async () => {
    const { client, run } = fixture();
    const ready = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    const late = vi.fn<typeof applyLocalMigrations>(async (c) => {
      ready.resolve();
      await resume.promise;
      await c.query("AFTER_LOSS");
      return [];
    });
    const outcome = run(late).catch((error: unknown) => error);
    await ready.promise;
    await new Promise<void>((resolve) =>
      setImmediate(() => {
        client.emit("error", new Error("private-password-and-token"));
        resolve();
      }),
    );
    resume.resolve();
    const error = await outcome;
    await tick();
    expect(error).toBeInstanceOf(MigrationConnectionFailure);
    expect(error).toMatchObject({ outcome: "BEFORE_COMMIT" });
    expect(JSON.stringify(error)).not.toContain("private-password-and-token");
    expect(client.query.mock.calls.map(([sql]) => sql)).toEqual([
      identityQuery,
      clusterProofQuery,
    ]);
    expect(client.end).toHaveBeenCalledOnce();
    expect(client.listenerCount("error")).toBe(0);
  });
  it("perda durante COMMIT gera resultado incerto sem repetir ou enviar ROLLBACK após perda", async () => {
    const { client, run } = fixture();
    client.query.mockImplementation(async (sql) => {
      if (sql === identityQuery) return { rows: [actual] };
      if (sql === clusterProofQuery)
        return {
          rows: [
            {
              name: "cluster_name",
              context: "postmaster",
              pending_restart: false,
            },
          ],
        };
      if (sql === "COMMIT") {
        setImmediate(() => client.emit("error", new Error("private")));
        return new Promise(() => {});
      }
      return { rows: [] };
    });
    const apply = vi.fn<typeof applyLocalMigrations>(async (c) => {
      try {
        await c.query("COMMIT");
      } catch (error) {
        await c.query("ROLLBACK").catch(() => {});
        throw error;
      }
      return [];
    });
    await expect(run(apply)).rejects.toMatchObject({
      outcome: "COMMIT_UNKNOWN",
    });
    expect(
      client.query.mock.calls.filter(([sql]) => sql === "COMMIT"),
    ).toHaveLength(1);
    expect(client.query.mock.calls.some(([sql]) => sql === "ROLLBACK")).toBe(
      false,
    );
  });
  it("rejeição da Promise de COMMIT também mantém resultado potencialmente incerto", async () => {
    const { client, run } = fixture();
    client.query.mockImplementation(async (sql) => {
      if (sql === identityQuery) return { rows: [actual] };
      if (sql === clusterProofQuery)
        return {
          rows: [
            {
              name: "cluster_name",
              context: "postmaster",
              pending_restart: false,
            },
          ],
        };
      throw new Error("private");
    });
    const apply = vi.fn<typeof applyLocalMigrations>(async (c) => {
      await c.query("COMMIT");
      return [];
    });
    await expect(run(apply)).rejects.toMatchObject({
      outcome: "COMMIT_UNKNOWN",
    });
  });
  it("erro durante encerramento não transforma COMMIT confirmado em operação não confirmada", async () => {
    const { client, run } = fixture();
    const apply = vi.fn<typeof applyLocalMigrations>(async (c) => {
      await c.query("COMMIT");
      return [];
    });
    client.end.mockImplementationOnce(async () => {
      await tick();
      client.emit("error", new Error("private"));
    });
    await expect(run(apply)).rejects.toMatchObject({
      outcome: "COMMIT_CONFIRMED",
    });
    expect(client.listenerCount("error")).toBe(0);
  });
  it("falha secundária de end preserva o erro primário e listeners alheios", async () => {
    const { client, run } = fixture({ cluster: "18/main" });
    const other = () => {};
    client.on("error", other);
    client.end.mockRejectedValueOnce(new Error("private-end"));
    await expect(run()).rejects.toThrow("isolamento incompatível");
    expect(client.listeners("error")).toEqual([other]);
  });
});
