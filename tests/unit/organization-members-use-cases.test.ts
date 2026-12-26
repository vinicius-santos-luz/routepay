import { beforeEach, describe, expect, it, vi } from "vitest";
import { memberUseCases } from "@/modules/organizations/application/member-use-cases";
import { MemberActor } from "@/modules/organizations/application/member-access";
import type { MemberRepository } from "@/modules/organizations/application/member-repository";
import { OrganizationError } from "@/modules/organizations/domain/errors";
import { organizationId, userId } from "../fixtures/organizations";

const email = "person@example.invalid";
const token = "x".repeat(43);
const hash = "a".repeat(64);
const identity = vi.fn(async () => ({
  id: userId,
  email,
  emailVerified: true,
}));
const repository: MemberRepository = {
  listMembers: vi.fn(),
  createInvitation: vi.fn(),
  listInvitations: vi.fn(),
  revokeInvitation: vi.fn(),
  previewInvitation: vi.fn(),
  acceptInvitation: vi.fn(),
};
const tokens = {
  issue: vi.fn(() => ({ token, hash })),
  hash: vi.fn(() => hash),
};
const useCases = () => memberUseCases(identity, repository, tokens);
beforeEach(() => vi.clearAllMocks());

describe("casos de uso de membros sem banco ou Google", () => {
  it("deriva identidade exclusivamente do leitor e só devolve token após persistência", async () => {
    vi.mocked(repository.createInvitation).mockResolvedValue({
      id: userId,
      organizationId,
      role: "OPERATOR",
      recipientEmail: email,
      createdBy: userId,
      createdAt: "2026-11-08",
      expiresAt: "2026-11-11",
    });
    const result = await useCases().createInvitation(
      organizationId,
      " Person@Example.Invalid ",
      "OPERATOR",
    );
    expect(repository.createInvitation).toHaveBeenCalledWith(
      expect.any(MemberActor),
      organizationId,
      email,
      "OPERATOR",
      hash,
    );
    expect(result.token === token).toBe(true);
    vi.mocked(repository.createInvitation).mockRejectedValueOnce(
      new Error("internal"),
    );
    await expect(
      useCases().createInvitation(organizationId, email, "OPERATOR"),
    ).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });
  it("hashes token para consulta; não encaminha texto claro ao repositório", async () => {
    await useCases().previewInvitation(token);
    expect(repository.previewInvitation).toHaveBeenCalledWith(
      expect.any(MemberActor),
      hash,
    );
    expect(repository.acceptInvitation).not.toHaveBeenCalled();
    expect(
      JSON.stringify(
        vi.mocked(repository.acceptInvitation).mock.calls,
      ).includes(token),
    ).toBe(false);
  });
  it("nega token e sessão válidos sem criar vínculo ou conceder papel", async () => {
    const membership = { role: "OPERATOR", status: "SUSPENDED" };
    const initial = { ...membership };
    vi.mocked(repository.acceptInvitation).mockImplementation(async () => {
      membership.role = "OWNER";
      membership.status = "ACTIVE";
      return organizationId;
    });
    await expect(useCases().acceptInvitation(token)).rejects.toMatchObject({
      code: "INVITATION_ACCEPTANCE_BLOCKED",
    });
    expect(identity).toHaveBeenCalled();
    expect(repository.acceptInvitation).not.toHaveBeenCalled();
    expect(tokens.hash).not.toHaveBeenCalled();
    expect(membership).toEqual(initial);
  });
  it("revalida entradas antes do repositório", async () => {
    await expect(useCases().listMembers("invalid")).rejects.toBeInstanceOf(
      OrganizationError,
    );
    await expect(
      useCases().createInvitation(organizationId, email, "__proto__"),
    ).rejects.toBeInstanceOf(OrganizationError);
    await expect(useCases().previewInvitation(null)).rejects.toBeInstanceOf(
      OrganizationError,
    );
    expect(repository.listMembers).not.toHaveBeenCalled();
    expect(repository.createInvitation).not.toHaveBeenCalled();
    expect(repository.previewInvitation).not.toHaveBeenCalled();
  });
  it.each([
    null,
    { id: userId, email, emailVerified: false },
    { id: userId, email, emailVerified: "true" },
  ])(
    "recusa ausência de identidade/verificação confiável, caso %#",
    async (user) => {
      const api = memberUseCases(async () => user as never, repository, tokens);
      await expect(api.listMembers(organizationId)).rejects.toMatchObject({
        code: "UNAUTHENTICATED",
      });
      await expect(api.acceptInvitation(token)).rejects.toMatchObject({
        code: "UNAUTHENTICATED",
      });
      expect(repository.listMembers).not.toHaveBeenCalled();
      expect(repository.acceptInvitation).not.toHaveBeenCalled();
    },
  );
  it("nega falha de sessão sem abrir o repositório", async () => {
    const api = memberUseCases(
      async () => {
        throw new Error("private");
      },
      repository,
      tokens,
    );
    await expect(api.listInvitations(organizationId)).rejects.toMatchObject({
      code: "UNAVAILABLE",
    });
    expect(repository.listInvitations).not.toHaveBeenCalled();
  });
  it("repassa somente erros de domínio sanitizados", async () => {
    vi.mocked(repository.revokeInvitation).mockRejectedValueOnce(
      new OrganizationError("ACCESS_DENIED"),
    );
    await expect(
      useCases().revokeInvitation(organizationId, userId),
    ).rejects.toMatchObject({ code: "ACCESS_DENIED" });
  });
});
