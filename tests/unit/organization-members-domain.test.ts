import { describe, expect, it } from "vitest";
import { OrganizationError } from "@/modules/organizations/domain/errors";
import {
  assertInvitationAcceptable,
  assertInvitationTransition,
  invitationStatuses,
  normalizeInvitationEmail,
  parseInvitationRole,
  parseInvitationToken,
} from "@/modules/organizations/domain/invitations";
import {
  assertMemberPermission,
  memberActions,
} from "@/modules/organizations/domain/member-permissions";
import {
  membershipRoles,
  type MembershipRole,
} from "@/modules/organizations/domain/organization";
import {
  organizationId,
  otherOrganizationId,
  otherUserId,
  membershipId,
  userId,
} from "../fixtures/organizations";

const organization = { id: organizationId, status: "ACTIVE" as const };
const member = {
  id: membershipId,
  organizationId,
  userId,
  role: "OWNER" as const,
  status: "ACTIVE" as const,
};
const email = "person+tag@example.invalid";

describe("matriz de membros com negação por padrão", () => {
  it.each(membershipRoles)(
    "lista membros somente com vínculo ativo: %s",
    (role) => {
      expect(() =>
        assertMemberPermission(
          userId,
          organization,
          { ...member, role },
          "LIST_MEMBERS",
        ),
      ).not.toThrow();
      for (const status of ["SUSPENDED", "REMOVED"] as const)
        expect(() =>
          assertMemberPermission(
            userId,
            organization,
            { ...member, role, status },
            "LIST_MEMBERS",
          ),
        ).toThrow(OrganizationError);
    },
  );
  it.each(
    membershipRoles.flatMap((role) =>
      membershipRoles.map((target) => [role, target] as const),
    ),
  )("convidar %s → %s", (role, target) => {
    const check = () =>
      assertMemberPermission(
        userId,
        organization,
        { ...member, role },
        "CREATE_INVITATION",
        { role: target, createdBy: userId },
      );
    if (role === "OWNER" || (role === "ADMIN" && target === "OPERATOR"))
      expect(check).not.toThrow();
    else expect(check).toThrow(OrganizationError);
  });
  it.each(
    membershipRoles.flatMap((role) =>
      membershipRoles.flatMap((target) =>
        [userId, otherUserId].map(
          (creator) => [role, target, creator] as const,
        ),
      ),
    ),
  )("revogar %s / %s / criador %s", (role, target, createdBy) => {
    const check = () =>
      assertMemberPermission(
        userId,
        organization,
        { ...member, role },
        "REVOKE_INVITATION",
        { role: target, createdBy },
      );
    if (
      role === "OWNER" ||
      (role === "ADMIN" && target === "OPERATOR" && createdBy === userId)
    )
      expect(check).not.toThrow();
    else expect(check).toThrow(OrganizationError);
  });
  it.each(memberActions)(
    "nega acesso cruzado e organização inativa: %s",
    (action) => {
      for (const membership of [
        null,
        { ...member, userId: otherUserId },
        { ...member, organizationId: otherOrganizationId },
      ])
        expect(() =>
          assertMemberPermission(userId, organization, membership, action),
        ).toThrow(OrganizationError);
      expect(() =>
        assertMemberPermission(
          userId,
          { ...organization, status: "INACTIVE" },
          member,
          action,
        ),
      ).toThrow(OrganizationError);
    },
  );
  it("OPERATOR não lista convites nem administra; nenhum caso altera papel/remove", () => {
    expect(() =>
      assertMemberPermission(
        userId,
        organization,
        { ...member, role: "OPERATOR" },
        "LIST_INVITATIONS",
      ),
    ).toThrow();
    for (const role of ["OWNER", "ADMIN"] as const)
      expect(() =>
        assertMemberPermission(
          userId,
          organization,
          { ...member, role },
          "LIST_INVITATIONS",
        ),
      ).not.toThrow();
    for (const action of [
      "CHANGE_ROLE",
      "REMOVE_MEMBER",
      "toString",
      "constructor",
      "__proto__",
      null,
      {},
      Symbol("invalid"),
    ])
      expect(() =>
        assertMemberPermission(userId, organization, member, action as never),
      ).toThrow(OrganizationError);
  });
});

describe("emails e estados adversariais", () => {
  it("normaliza caixa/espaços, preservando pontos e +, sem equivalência Gmail", () => {
    expect(normalizeInvitationEmail("  First.Last+Tag@Example.Invalid  ")).toBe(
      "first.last+tag@example.invalid",
    );
    expect(normalizeInvitationEmail("a.b@gmail.com")).not.toBe(
      normalizeInvitationEmail("ab@gmail.com"),
    );
    expect(normalizeInvitationEmail("a+tag@gmail.com")).not.toBe(
      normalizeInvitationEmail("a@gmail.com"),
    );
    expect(
      normalizeInvitationEmail(
        "\u00A0\uFEFF First.Last+Tag@Example.Invalid \u00A0\uFEFF",
      ),
    ).toBe("first.last+tag@example.invalid");
  });
  it.each([
    "",
    null,
    123,
    {},
    [],
    "toString",
    "constructor",
    "__proto__",
    "a..b@example.invalid",
    ".a@example.invalid",
    "a@-example.invalid",
    "a@ex..invalid",
    "a@" + "x".repeat(64) + ".invalid",
    "x".repeat(65) + "@example.invalid",
    "á@example.invalid",
    "a@exámple.invalid",
    "a\u200b@example.invalid",
    "a\n@example.invalid",
    "🚀@example.invalid",
    "a\u0000@example.invalid",
    "a@@example.invalid",
    "\u212Aate@example.invalid",
    "person@\u212A.example.invalid",
    "\uFF2Bate@example.invalid",
    "\u0130@example.invalid",
    "per\u00A0son@example.invalid",
    "person@exam\uFEFFple.invalid",
  ])("recusa email inválido, caso %#", (value) => {
    expect(() => normalizeInvitationEmail(value)).toThrow(OrganizationError);
  });
  const invalid = [
    "toString",
    "constructor",
    "__proto__",
    "UNKNOWN",
    null,
    1,
    {},
    [],
    true,
    Symbol("invalid"),
  ];
  it.each(invalid.map((value, index) => ({ value, index })))(
    "nega estados/papéis incompatíveis $index",
    ({ value }) => {
      expect(() => parseInvitationRole(value)).toThrow(OrganizationError);
      expect(() => assertInvitationTransition(value, "ACCEPTED")).toThrow(
        OrganizationError,
      );
      expect(() => assertInvitationTransition("PENDING", value)).toThrow(
        OrganizationError,
      );
      expect(() =>
        assertMemberPermission(
          userId,
          organization,
          { ...member, role: value as MembershipRole },
          "LIST_MEMBERS",
        ),
      ).toThrow(OrganizationError);
    },
  );
  it.each(
    invitationStatuses.flatMap((from) =>
      invitationStatuses.map((to) => [from, to] as const),
    ),
  )("transição %s → %s", (from, to) => {
    const check = () => assertInvitationTransition(from, to);
    if (from === "PENDING" && to !== "PENDING") expect(check).not.toThrow();
    else expect(check).toThrow(OrganizationError);
  });
  it.each([
    null,
    undefined,
    {},
    "",
    "x".repeat(42),
    "x".repeat(44),
    "/".repeat(43),
    "🚀".repeat(43),
    "x".repeat(42) + "\n",
  ])("nega token inválido, caso %#", (value) =>
    expect(() => parseInvitationToken(value)).toThrow(OrganizationError),
  );
  it("recusa destinatário diferente, prazo no limite e estados terminais", () => {
    const now = new Date("2026-11-08T12:00:00Z");
    const valid = {
      status: "PENDING" as const,
      recipientEmail: email,
      expiresAt: "2026-11-08T12:01:00Z",
    };
    expect(() => assertInvitationAcceptable(valid, email, now)).not.toThrow();
    for (const status of ["ACCEPTED", "REVOKED", "EXPIRED"] as const)
      expect(() =>
        assertInvitationAcceptable({ ...valid, status }, email, now),
      ).toThrow(OrganizationError);
    expect(() =>
      assertInvitationAcceptable(valid, "other@example.invalid", now),
    ).toThrow();
    expect(() =>
      assertInvitationAcceptable(
        { ...valid, expiresAt: now.toISOString() },
        email,
        now,
      ),
    ).toThrow();
    expect(() =>
      assertInvitationAcceptable(
        { ...valid, expiresAt: "invalid" },
        email,
        now,
      ),
    ).toThrow();
  });
});
