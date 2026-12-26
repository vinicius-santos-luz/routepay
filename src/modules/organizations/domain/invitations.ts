import { OrganizationError } from "./errors";
import { membershipRoles, type MembershipRole } from "./organization";

export const invitationStatuses = [
  "PENDING",
  "ACCEPTED",
  "REVOKED",
  "EXPIRED",
] as const;
export type InvitationStatus = (typeof invitationStatuses)[number];
export const invitationLifetimeHours = 72;

/** ASCII dot-atom only in this release; matches Better Auth's lowercase identity.
 * Preserve dots and + tags. No Gmail aliases, NFC, IDNA or provider-specific rules.
 */
export function normalizeInvitationEmail(value: unknown): string {
  if (typeof value !== "string") throw new OrganizationError("INVALID_INPUT");
  const trimmed = value.trim();
  // Preserve ECMAScript boundary whitespace; reject Unicode in the address
  // before casing can turn characters such as U+212A into ASCII.
  if (
    trimmed.length > 254 ||
    [...trimmed].some((character) => character.charCodeAt(0) > 0x7f)
  )
    throw new OrganizationError("INVALID_INPUT");
  const email = trimmed.toLowerCase();
  const parts = email.split("@");
  const local = parts[0];
  const domain = parts[1];
  if (
    parts.length !== 2 ||
    !local ||
    !domain ||
    email.length > 254 ||
    local.length > 64 ||
    !/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/.test(
      local,
    ) ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(
      domain,
    )
  ) {
    throw new OrganizationError("INVALID_INPUT");
  }
  return email;
}

export function parseInvitationRole(value: unknown): MembershipRole {
  if (!membershipRoles.includes(value as MembershipRole))
    throw new OrganizationError("INVALID_INPUT");
  return value as MembershipRole;
}

export function parseInvitationToken(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) {
    throw new OrganizationError("INVITATION_UNAVAILABLE");
  }
  return value;
}

export function assertInvitationTransition(from: unknown, to: unknown) {
  if (
    from !== "PENDING" ||
    !["ACCEPTED", "REVOKED", "EXPIRED"].includes(to as string)
  ) {
    throw new OrganizationError("INVALID_TRANSITION");
  }
}

export function assertInvitationAcceptable(
  invitation: {
    status: InvitationStatus;
    recipientEmail: string;
    expiresAt: string;
  },
  verifiedEmail: string,
  now: Date,
) {
  if (
    invitation.status !== "PENDING" ||
    !Number.isFinite(now.getTime()) ||
    !Number.isFinite(Date.parse(invitation.expiresAt)) ||
    Date.parse(invitation.expiresAt) <= now.getTime() ||
    invitation.recipientEmail !== normalizeInvitationEmail(verifiedEmail)
  ) {
    throw new OrganizationError("INVITATION_UNAVAILABLE");
  }
}
