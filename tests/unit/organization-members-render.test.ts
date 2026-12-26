import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useActionState: () => [
    { error: null, token: "x".repeat(43) },
    () => {},
    false,
  ],
}));
vi.mock("@/modules/organizations/presentation/member-actions", () => ({
  createInvitationAction: vi.fn(),
  revokeInvitationAction: vi.fn(),
  previewInvitationAction: vi.fn(),
  acceptInvitationAction: vi.fn(),
}));
import { InvitationAdmin } from "@/modules/organizations/presentation/invitation-admin";
import { AcceptInvitation } from "@/modules/organizations/presentation/accept-invitation";

describe("renderização segura do resultado da Server Action", () => {
  it("tolera SSR com token emitido sem window, sem token em markup/URL e sem origin inventada", () => {
    expect(typeof window).toBe("undefined");
    const html = renderToStaticMarkup(
      createElement(InvitationAdmin, {
        organizationId: "11111111-1111-4111-8111-111111111111",
        role: "OWNER",
        invitations: [],
      }),
    );
    expect(html.includes("x".repeat(43))).toBe(false);
    expect(html).toContain("Ative o JavaScript");
    expect(html).not.toContain("#token=");
  });
  it("aceitação usa snapshot SSR vazio e não renderiza submissão GET nem identidade inventada", () => {
    const html = renderToStaticMarkup(
      createElement(AcceptInvitation, {
        authenticated: true,
        unavailable: false,
      }),
    );
    expect(html).toContain("Abra o link original");
    expect(html).not.toContain("<form");
    expect(html).not.toContain("#token=");
    const anonymous = renderToStaticMarkup(
      createElement(AcceptInvitation, {
        authenticated: false,
        unavailable: false,
      }),
    );
    expect(anonymous).toContain('href="/login"');
    expect(anonymous).not.toContain("#token=");
  });
});
