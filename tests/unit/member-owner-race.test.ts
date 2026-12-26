import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkLastOwnerRace,
  OwnerRaceCleanupError,
} from "../integration/member-owner-race";

type Runtime = Parameters<typeof checkLastOwnerRace>[0];
const organization = "11111111-1111-4111-8111-111111111111";
const firstOwner = "22222222-2222-4222-8222-222222222222";
const secondOwner = "33333333-3333-4333-8333-333333333333";
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
function fixture() {
  const log: string[] = [];
  const waiting = Promise.withResolvers<{ rows: Record<string, unknown>[] }>();
  // Always observe the simulated driver rejection, including partial acquisition.
  void waiting.promise.catch(() => {});
  const clients = [0, 1].map((index) => {
    const query = vi.fn(async (sql: string) => {
      log.push(`${index}:${sql}`);
      if (index === 1 && sql.includes("FOR UPDATE")) return waiting.promise;
      if (index === 0 && sql === "COMMIT")
        waiting.resolve({ rows: [{ id: organization }] });
      if (index === 1 && sql === "COMMIT")
        throw Object.assign(new Error("synthetic constraint"), {
          code: "23514",
        });
      return { rows: [] as Record<string, unknown>[] };
    });
    return Object.assign(new EventEmitter(), {
      query,
      connection: {
        stream: {
          destroy: vi.fn(() => {
            log.push(`${index}:destroy`);
            waiting.reject(new Error("synthetic disconnect"));
          }),
        },
      },
      end: vi.fn(async () => {
        log.push(`${index}:end`);
      }),
      release: vi.fn((invalid?: boolean) => {
        log.push(`${index}:release:${invalid}`);
      }),
    });
  });
  const connect = vi
    .fn()
    .mockResolvedValueOnce(clients[0])
    .mockResolvedValueOnce(clients[1]);
  const observer = { query: vi.fn(async () => ({ rows: [{ n: 1 }] })) };
  const runtime = {
    guard: () => ({ connect }),
    pid: vi.fn(async (client: unknown) => (client === clients[0] ? 100 : 101)),
    waitBlocked: vi.fn(async () => {}),
    withClient: vi.fn(
      async (_role: unknown, work: (c: typeof observer) => Promise<unknown>) =>
        work(observer),
    ),
    expectDisconnect: vi.fn(),
  };
  const run = () =>
    checkLastOwnerRace(
      runtime as unknown as Runtime,
      organization,
      firstOwner,
      secondOwner,
      new AbortController().signal,
    );
  return { clients, connect, observer, runtime, log, waiting, run };
}

afterEach(() => vi.useRealTimers());
describe("último OWNER: coordenação offline sem conexão PostgreSQL", () => {
  it("caminho positivo aguarda o UPDATE e o COMMIT rejeitado antes de liberar clientes", async () => {
    const { clients, observer, run, log } = fixture();
    await run();
    expect(clients[1]!.query.mock.calls.map(([sql]) => sql)).toEqual([
      "BEGIN ISOLATION LEVEL READ COMMITTED",
      "SET LOCAL lock_timeout='5s'",
      "SELECT id FROM public.organizations WHERE id=$1 FOR UPDATE",
      "UPDATE public.organization_memberships SET status='SUSPENDED' WHERE organization_id=$1 AND user_id=$2",
      "COMMIT",
    ]);
    expect(observer.query).toHaveBeenCalledOnce();
    expect(log.indexOf("1:COMMIT")).toBeLessThan(log.indexOf("1:release:true"));
    for (const client of clients) {
      expect(client.connection.stream.destroy).toHaveBeenCalledOnce();
      expect(client.release).toHaveBeenCalledExactlyOnceWith(true);
    }
  });
  it("falha de waitBlocked cancela continuação e nunca envia UPDATE após iniciar limpeza", async () => {
    const { clients, runtime, run, log, waiting } = fixture();
    const failure = new Error("observer failed");
    runtime.waitBlocked.mockRejectedValueOnce(failure);
    await expect(run()).rejects.toBe(failure);
    waiting.resolve({ rows: [{ id: organization }] });
    await tick();
    expect(
      clients[1]!.query.mock.calls.some(([sql]) => sql.startsWith("UPDATE")),
    ).toBe(false);
    const firstClose = log.findIndex((item) => item.endsWith(":destroy"));
    expect(firstClose).toBeGreaterThanOrEqual(0);
    expect(
      log
        .slice(firstClose)
        .every(
          (item) =>
            !item.includes("SELECT") &&
            !item.includes("UPDATE") &&
            !item.includes("ROLLBACK"),
        ),
    ).toBe(true);
    for (const client of clients)
      expect(client.release).toHaveBeenCalledExactlyOnceWith(true);
  });
  it("SELECT que conclui com sucesso durante limpeza também não dispara continuação", async () => {
    const { clients, runtime, run, waiting } = fixture();
    const failure = new Error("observer failed");
    runtime.waitBlocked.mockRejectedValueOnce(failure);
    clients[0]!.connection.stream.destroy.mockImplementationOnce(() =>
      waiting.resolve({ rows: [{ id: organization }] }),
    );
    await expect(run()).rejects.toBe(failure);
    await tick();
    expect(
      clients[1]!.query.mock.calls.some(([sql]) => sql.startsWith("UPDATE")),
    ).toBe(false);
  });
  it("não libera enquanto o encerramento dos clientes ainda está pendente", async () => {
    const { clients, runtime, run } = fixture();
    const closing = Promise.withResolvers<void>();
    runtime.waitBlocked.mockRejectedValueOnce(new Error("observer failed"));
    clients[1]!.end.mockImplementationOnce(() => closing.promise);
    const outcome = run().catch((error) => error);
    await tick();
    expect(clients[0]!.release).not.toHaveBeenCalled();
    expect(clients[1]!.release).not.toHaveBeenCalled();
    closing.resolve();
    await outcome;
    for (const client of clients)
      expect(client.release).toHaveBeenCalledExactlyOnceWith(true);
  });
  it("limita a espera de encerramento e retorna código sanitizado sem consultas tardias", async () => {
    vi.useFakeTimers();
    const { clients, runtime, run, waiting } = fixture();
    runtime.waitBlocked.mockRejectedValueOnce(
      new Error("private-observer-detail"),
    );
    clients[1]!.end.mockImplementationOnce(() => new Promise(() => {}));
    const outcome = run().catch((error) => error);
    await vi.advanceTimersByTimeAsync(1000);
    const error = await outcome;
    expect(error).toBeInstanceOf(OwnerRaceCleanupError);
    expect(error.code).toBe("CLEANUP_TIMEOUT");
    expect(String(error)).not.toContain("private-observer-detail");
    waiting.resolve({ rows: [] });
    await Promise.resolve();
    expect(
      clients[1]!.query.mock.calls.some(([sql]) => sql.startsWith("UPDATE")),
    ).toBe(false);
    for (const client of clients)
      expect(client.release).toHaveBeenCalledExactlyOnceWith(true);
  });
  it("falha ao adquirir o segundo cliente encerra e descarta o primeiro", async () => {
    const { clients, connect, run } = fixture();
    connect
      .mockReset()
      .mockResolvedValueOnce(clients[0])
      .mockRejectedValueOnce(new Error("synthetic connect failure"));
    await expect(run()).rejects.toThrow("synthetic connect failure");
    expect(clients[0]!.connection.stream.destroy).toHaveBeenCalledOnce();
    expect(clients[0]!.release).toHaveBeenCalledExactlyOnceWith(true);
    expect(clients[1]!.release).not.toHaveBeenCalled();
  });
  it("falha em end é sanitizada e descarta todos os clientes", async () => {
    const { clients, run } = fixture();
    clients[1]!.end.mockRejectedValueOnce(new Error("private-end-detail"));
    await expect(run()).rejects.toMatchObject({ code: "CLEANUP_FAILED" });
    for (const client of clients)
      expect(client.release).toHaveBeenCalledExactlyOnceWith(true);
  });
});
