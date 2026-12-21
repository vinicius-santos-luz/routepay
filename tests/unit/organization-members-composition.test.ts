import { beforeEach, describe, expect, it, vi } from "vitest";
import { organizationId, userId } from "../fixtures/organizations";
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  environment: vi.fn(),
  pool: vi.fn(),
  list: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/server/auth/session", () => ({ getSessionState: mocks.session }));
vi.mock("@/server/auth/environment", () => ({
  readAuthEnvironment: mocks.environment,
}));
vi.mock("@/server/db/pool", () => ({ getAuthPool: mocks.pool }));
vi.mock(
  "@/modules/organizations/infrastructure/postgres-member-repository",
  () => ({
    PostgresMemberRepository: class {
      constructor(private readonly readPool: () => unknown) {}
      listMembers(actor: unknown, id: unknown) {
        this.readPool();
        return mocks.list(actor, id);
      }
    },
  }),
);
import { getMemberUseCases } from "@/server/authorization/organization-members";

beforeEach(() => vi.clearAllMocks());

describe("fronteira de sessão real do servidor, com leitor simulado", () => {
  it("sessão válida não libera aceite nem abre pool, mesmo com flags de ambiente", async () => {
    vi.stubEnv("INVITATION_ACCEPTANCE_ENABLED", "true");
    vi.stubEnv("ALLOW_INVITATION_ACCEPTANCE", "true");
    try {
      mocks.session.mockResolvedValue({
        status: "authenticated",
        user: {
          id: userId,
          email: "person@example.invalid",
          emailVerified: true,
        },
      });
      await expect(
        getMemberUseCases().acceptInvitation("x".repeat(43)),
      ).rejects.toMatchObject({
        code: "INVITATION_ACCEPTANCE_BLOCKED",
      });
      expect(mocks.environment).not.toHaveBeenCalled();
      expect(mocks.pool).not.toHaveBeenCalled();
      expect(mocks.list).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it.each(["anonymous", "unavailable"])(
    "nega %s sem pool/configuração",
    async (status) => {
      mocks.session.mockResolvedValue({ status });
      await expect(
        getMemberUseCases().listMembers(organizationId),
      ).rejects.toMatchObject({
        code: status === "anonymous" ? "UNAUTHENTICATED" : "UNAVAILABLE",
      });
      expect(mocks.environment).not.toHaveBeenCalled();
      expect(mocks.pool).not.toHaveBeenCalled();
    },
  );
  it("projeta id/email verificado exclusivamente do Better Auth, sem credencial migrator", async () => {
    mocks.session.mockResolvedValue({
      status: "authenticated",
      user: {
        id: userId,
        email: "Person@Example.Invalid",
        emailVerified: true,
      },
    });
    mocks.environment.mockReturnValue({ database: { user: "routepay_app" } });
    mocks.list.mockResolvedValue([]);
    await getMemberUseCases().listMembers(organizationId);
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: expect.objectContaining({ userId }),
        email: "person@example.invalid",
      }),
      organizationId,
    );
    expect(mocks.pool).toHaveBeenCalledWith({ user: "routepay_app" });
  });
});
