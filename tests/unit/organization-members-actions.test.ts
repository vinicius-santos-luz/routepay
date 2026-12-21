import { beforeEach, describe, expect, it, vi } from "vitest";
import { organizationId, userId, otherUserId } from "../fixtures/organizations";
const mocks = vi.hoisted(() => ({
  createInvitation: vi.fn(),
  revokeInvitation: vi.fn(),
  previewInvitation: vi.fn(),
  acceptInvitation: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("@/server/authorization/organization-members", () => ({
  getMemberUseCases: () => mocks,
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
import {
  acceptInvitationAction,
  createInvitationAction,
  previewInvitationAction,
  revokeInvitationAction,
} from "@/modules/organizations/presentation/member-actions";
import { takeInvitationFragment } from "@/modules/organizations/presentation/invitation-fragment";
import { OrganizationError } from "@/modules/organizations/domain/errors";
const token = "x".repeat(43);
beforeEach(() => vi.resetAllMocks());
function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

describe("Server Actions não aceitam identidade do navegador", () => {
  it("emissão encaminha apenas organização/email/papel pretendido, sem ator", async () => {
    mocks.createInvitation.mockResolvedValue({ token });
    const data = form({
      organizationId,
      email: "recipient@example.invalid",
      role: "OPERATOR",
      userId: otherUserId,
      actorEmail: "forged@example.invalid",
      createdBy: otherUserId,
      token: "ignored",
    });
    const result = await createInvitationAction({ error: null }, data);
    expect(mocks.createInvitation).toHaveBeenCalledExactlyOnceWith(
      organizationId,
      "recipient@example.invalid",
      "OPERATOR",
    );
    expect(result.token === token).toBe(true);
  });
  it("consulta ignora identidade do navegador e aceite permanece bloqueado", async () => {
    mocks.acceptInvitation.mockResolvedValue(organizationId);
    const data = form({
      token,
      confirm: "yes",
      email: "forged@example.invalid",
      role: "OWNER",
      userId: otherUserId,
    });
    await previewInvitationAction({ error: null }, data);
    const result = await acceptInvitationAction({ error: null }, data);
    expect(mocks.previewInvitation).toHaveBeenCalledExactlyOnceWith(token);
    expect(mocks.acceptInvitation).not.toHaveBeenCalled();
    expect(result).toEqual({
      error: new OrganizationError("INVITATION_ACCEPTANCE_BLOCKED").message,
    });
    expect(
      JSON.stringify(mocks.revalidatePath.mock.calls).includes(token),
    ).toBe(false);
  });
  it("requer confirmação explícita para aceitar/revogar", async () => {
    const data = form({ token, organizationId, invitationId: userId });
    expect(
      (await acceptInvitationAction({ error: null }, data)).error,
    ).toBeTruthy();
    expect(
      (await revokeInvitationAction({ error: null }, data)).error,
    ).toBeTruthy();
    expect(mocks.acceptInvitation).not.toHaveBeenCalled();
    expect(mocks.revokeInvitation).not.toHaveBeenCalled();
    data.set("confirm", "yes");
    await revokeInvitationAction({ error: null }, data);
    expect(mocks.revokeInvitation).toHaveBeenCalledWith(organizationId, userId);
  });
  it("rejeita campos ambíguos e File, sem chamar casos de uso", async () => {
    const data = form({
      organizationId,
      email: "a@example.invalid",
      role: "OPERATOR",
    });
    data.append("role", "OWNER");
    expect(
      (await createInvitationAction({ error: null }, data)).error,
    ).toBeTruthy();
    const invalid = form({ token });
    invalid.set("token", new File(["fake"], "fake"));
    expect(
      (await previewInvitationAction({ error: null }, invalid)).error,
    ).toBeTruthy();
    expect(mocks.createInvitation).not.toHaveBeenCalled();
    expect(mocks.previewInvitation).not.toHaveBeenCalled();
  });
  it("não registra token nem devolve erro cru em falha da operação", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.acceptInvitation.mockRejectedValue(new Error(`private:${token}`));
    const result = await acceptInvitationAction(
      { error: null, token },
      form({ token, confirm: "yes" }),
    );
    expect(JSON.stringify(result).includes(token)).toBe(false);
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
  it.each(["create", "revoke"] as const)(
    "preserva %s confirmada mesmo se as invalidações falharem",
    async (operation) => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      mocks.createInvitation.mockResolvedValue({ token });
      mocks.revokeInvitation.mockResolvedValue(undefined);
      mocks.acceptInvitation.mockResolvedValue(organizationId);
      mocks.revalidatePath.mockImplementation(() => {
        throw new Error(`private:${token}`);
      });
      const data = form({
        organizationId,
        email: "a@example.invalid",
        role: "OPERATOR",
        invitationId: userId,
        confirm: "yes",
        token,
      });
      const action = {
        create: createInvitationAction,
        revoke: revokeInvitationAction,
        accept: acceptInvitationAction,
      }[operation];
      const result = await action({ error: null }, data);
      expect(result.error).toBeNull();
      expect(result.warning).toContain("Operação concluída");
      expect(result.warning?.includes(token)).toBe(false);
      expect(result.warning).not.toContain("private");
      if (operation === "create") expect(result.token === token).toBe(true);
      else expect(result.success).toBeTruthy();
      expect(mocks.revalidatePath).toHaveBeenCalledTimes(2);
      expect(log).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    },
  );
  it.each(["create", "revoke"] as const)(
    "não confunde indisponibilidade/COMMIT incerto em %s com falha secundária de cache",
    async (operation) => {
      mocks.createInvitation.mockRejectedValue(
        new OrganizationError("UNAVAILABLE"),
      );
      mocks.revokeInvitation.mockRejectedValue(
        new OrganizationError("UNAVAILABLE"),
      );
      mocks.acceptInvitation.mockRejectedValue(
        new OrganizationError("UNAVAILABLE"),
      );
      const action = {
        create: createInvitationAction,
        revoke: revokeInvitationAction,
        accept: acceptInvitationAction,
      }[operation];
      const result = await action(
        { error: null },
        form({
          organizationId,
          email: "a@example.invalid",
          role: "OPERATOR",
          invitationId: userId,
          confirm: "yes",
          token,
        }),
      );
      expect(result.error).toBe(new OrganizationError("UNAVAILABLE").message);
      expect(result.token).toBeUndefined();
      expect(result.organizationId).toBeUndefined();
      expect(result.success).toBeUndefined();
      expect(result.warning).toBeUndefined();
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
    },
  );
  it.each([
    {},
    { confirm: "yes", token },
    {
      confirm: "yes",
      token,
      emailVerified: "true",
      proofVerified: "true",
      allowAccept: "true",
      role: "OWNER",
    },
  ])(
    "chamada direta ignora sinais de liberação do navegador, caso %#",
    async (values) => {
      mocks.acceptInvitation.mockResolvedValue(organizationId);
      const result = await acceptInvitationAction(
        { error: null, success: "forged", organizationId },
        form(values),
      );
      expect(result).toEqual({
        error: new OrganizationError("INVITATION_ACCEPTANCE_BLOCKED").message,
      });
      expect(mocks.acceptInvitation).not.toHaveBeenCalled();
      expect(mocks.revalidatePath).not.toHaveBeenCalled();
    },
  );
});

describe("fragmento privado de convite", () => {
  it("extrai token, limpa URL sem persistir e não altera o original", () => {
    const history = { replaceState: vi.fn() };
    const location = {
      hash: `#token=${token}`,
      pathname: "/invitations/accept",
    };
    const result = takeInvitationFragment(location, history);
    expect(result === token).toBe(true);
    expect(history.replaceState).toHaveBeenCalledExactlyOnceWith(
      null,
      "",
      "/invitations/accept",
    );
  });
  it.each([
    "#token=invalid",
    "#token=x&token=y",
    "#token=" + token + "&other=value",
    "#token=%00",
    "#unknown=value",
  ])("limpa fragmento inválido, caso %#", (hash) => {
    const history = { replaceState: vi.fn() };
    expect(
      takeInvitationFragment(
        { hash, pathname: "/invitations/accept" },
        history,
      ),
    ).toBeNull();
    expect(history.replaceState).toHaveBeenCalledExactlyOnceWith(
      null,
      "",
      "/invitations/accept",
    );
  });
});
