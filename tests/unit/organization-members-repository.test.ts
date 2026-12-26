import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { PostgresMemberRepository } from "@/modules/organizations/infrastructure/postgres-member-repository";
import { MemberActor } from "@/modules/organizations/application/member-access";
import { invitationTokens } from "@/modules/organizations/infrastructure/invitation-tokens";
import {
  organizationConnection,
  organizationId,
  otherOrganizationId,
  userId,
  membershipId,
} from "../fixtures/organizations";

const email = "person@example.invalid";
const hash = "a".repeat(64);
const actor = () =>
  MemberActor.fromSession(async () => ({
    id: userId,
    email,
    emailVerified: true,
  }));
const row = {
  id: membershipId,
  organization_id: organizationId,
  recipient_email: email,
  role: "OPERATOR",
  created_by_user_id: userId,
  created_at: new Date("2026-11-08T12:00:00Z"),
  expires_at: new Date("2026-11-11T12:00:00Z"),
};

describe("tokens criptográficos, sem persistência ou valores nos relatórios", () => {
  it("emite 32 bytes CSPRNG, hashes SHA-256 e sem recuperar o token do hash", () => {
    const issued = Array.from({ length: 16 }, () => invitationTokens.issue());
    expect(
      issued.every(
        (item) =>
          Buffer.from(item.token, "base64url").length === 32 &&
          /^[A-Za-z0-9_-]{43}$/.test(item.token) &&
          /^[a-f0-9]{64}$/.test(item.hash) &&
          item.hash === invitationTokens.hash(item.token),
      ),
    ).toBe(true);
    expect(new Set(issued.map((item) => item.hash)).size).toBe(16);
    expect(
      invitationTokens.hash("x".repeat(43)) ===
        invitationTokens.hash("y".repeat(43)),
    ).toBe(false);
  });
});

describe("repositório de membros com pg simulado", () => {
  it("lista DTO mínimo sem email/identidade global/hash e parametriza contexto", async () => {
    const db = organizationConnection(async (sql) =>
      sql.includes("routepay_list_members")
        ? [
            {
              id: membershipId,
              name: "Pessoa",
              role: "OPERATOR",
              status: "ACTIVE",
              version: "2",
              email,
              token_hash: hash,
            },
          ]
        : [],
    );
    const result = await new PostgresMemberRepository(
      () => db.pool,
    ).listMembers(await actor(), organizationId);
    expect(result).toEqual([
      {
        id: membershipId,
        name: "Pessoa",
        role: "OPERATOR",
        status: "ACTIVE",
        version: "2",
      },
    ]);
    expect(db.query).toHaveBeenCalledWith(
      "SELECT * FROM public.routepay_list_members($1::uuid, $2::text)",
      [organizationId, email],
    );
    expect(db.query).toHaveBeenCalledWith(
      "SELECT pg_catalog.set_config('routepay.user_id', $1, true)",
      [userId],
    );
  });
  it("cria via função, lê projeção autorizada e só confirma após as duas operações", async () => {
    const db = organizationConnection(async (sql) =>
      sql.includes("routepay_create_invitation")
        ? [{ id: membershipId }]
        : sql.includes("routepay_list_invitations")
          ? [{ ...row, token_hash: hash }]
          : [],
    );
    const result = await new PostgresMemberRepository(
      () => db.pool,
    ).createInvitation(await actor(), organizationId, email, "OPERATOR", hash);
    expect(result).not.toHaveProperty("token_hash");
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining("routepay_create_invitation($1::uuid"),
      [organizationId, email, email, "OPERATOR", hash],
    );
    expect(db.query).toHaveBeenCalledWith("COMMIT");
    expect(
      db.query.mock.calls.some(
        ([sql]) => sql.includes(email) || sql.includes(hash),
      ),
    ).toBe(false);
  });
  it("recusa resposta de outra organização e reverte", async () => {
    const db = organizationConnection(async (sql) =>
      sql.includes("routepay_list_invitations")
        ? [{ ...row, organization_id: otherOrganizationId }]
        : [],
    );
    await expect(
      new PostgresMemberRepository(() => db.pool).listInvitations(
        await actor(),
        organizationId,
      ),
    ).rejects.toMatchObject({ code: "ACCESS_DENIED" });
    expect(db.query).toHaveBeenCalledWith("ROLLBACK");
    expect(db.query).not.toHaveBeenCalledWith("COMMIT");
  });
  it.each(["22023", "42501", "23505"])(
    "sanitiza recusa de aceitação SQLSTATE %s",
    async (code) => {
      const db = organizationConnection(async (sql) => {
        if (sql.includes("routepay_accept_invitation"))
          throw Object.assign(new Error("private-token-driver-detail"), {
            code,
          });
        return [];
      });
      await expect(
        new PostgresMemberRepository(() => db.pool).acceptInvitation(
          await actor(),
          hash,
        ),
      ).rejects.toMatchObject({ code: "INVITATION_UNAVAILABLE" });
      expect(db.query).toHaveBeenCalledWith("ROLLBACK");
    },
  );
  it("propaga indisponibilidade na falha SQL/rollback sem detalhes", async () => {
    const db = organizationConnection(async (sql) => {
      if (sql.includes("routepay_list_members") || sql === "ROLLBACK")
        throw new Error("private");
      return [];
    });
    await expect(
      new PostgresMemberRepository(() => db.pool).listMembers(
        await actor(),
        organizationId,
      ),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(db.release).toHaveBeenCalledWith(true);
  });
  it("descarta conexão perdida durante aceitação; não promete rollback nem inicia COMMIT", async () => {
    const db = organizationConnection(async (sql) => {
      if (sql.includes("routepay_accept_invitation"))
        await new Promise<void>((resolve) =>
          setTimeout(() => {
            db.events.emit("error", new Error("private"));
            resolve();
          }, 0),
        );
      return [];
    });
    await expect(
      new PostgresMemberRepository(() => db.pool).acceptInvitation(
        await actor(),
        hash,
      ),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(db.release).toHaveBeenCalledWith(true);
    expect(db.query).not.toHaveBeenCalledWith("COMMIT");
    expect(db.query).not.toHaveBeenCalledWith("ROLLBACK");
    expect(db.events.listenerCount("error")).toBe(1); // Only the pool idle listener remains.
  });
  it("trata uma aceitação e uma recusa concorrente simuladas; NÃO prova locking PostgreSQL", async () => {
    let used = false;
    const db = organizationConnection(async (sql) => {
      if (sql.includes("routepay_accept_invitation")) {
        if (used)
          throw Object.assign(new Error("synthetic-used"), { code: "22023" });
        used = true;
        return [{ id: organizationId }];
      }
      return [];
    });
    // Separate simulated clients, sharing only this fake response state.
    const db2 = organizationConnection(async (sql) => {
      if (sql.includes("routepay_accept_invitation"))
        throw Object.assign(new Error("synthetic-used"), { code: "22023" });
      return [];
    });
    const identity = await actor();
    const results = await Promise.allSettled([
      new PostgresMemberRepository(() => db.pool).acceptInvitation(
        identity,
        hash,
      ),
      new PostgresMemberRepository(() => db2.pool).acceptInvitation(
        identity,
        hash,
      ),
    ]);
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    expect(db2.query).toHaveBeenCalledWith("ROLLBACK");
  });
  it("nega capacidade falsificada antes de reservar conexão", () => {
    const db = organizationConnection();
    expect(() =>
      new PostgresMemberRepository(() => db.pool).listMembers(
        { actor: { userId }, email } as never,
        organizationId,
      ),
    ).toThrow();
    expect(db.connect).not.toHaveBeenCalled();
  });
});
