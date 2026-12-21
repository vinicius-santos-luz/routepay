import { normalizeInvitationEmail } from "./invitations";
import {
  parseUuid,
  membershipRoles,
  type MembershipRole,
} from "./organization";

export const emailProofPolicy = Object.freeze({
  purpose: "ACCEPT_ORGANIZATION_INVITATION" as const,
  lifetimeMs: 300_000,
  maxAttempts: 5,
  resendCooldownMs: 60_000,
  rateWindowMs: 900_000,
});

export class EmailProofError extends Error {
  constructor() {
    super("EMAIL_PROOF_UNAVAILABLE");
    this.name = "EmailProofError";
  }
}

/** Internal server identity, read from the validated Google/Better Auth session.
 * This is not a browser DTO or independent proof of mailbox possession.
 */
export interface EmailProofIdentity {
  userId: string;
  sessionId: string;
  accountId: string;
  googleSub: string;
  identityVersion: string;
  email: string;
  emailVerified: boolean;
  providerId: string;
  sessionExpiresAt: number;
}

export interface EmailProofBinding {
  purpose: typeof emailProofPolicy.purpose;
  userId: string;
  sessionId: string;
  accountId: string;
  googleSub: string;
  identityVersion: string;
  organizationId: string;
  invitationId: string;
  recipientEmail: string;
}

export interface EmailProofContext {
  identity: EmailProofIdentity;
  organization: { id: string; status: string };
  invitation: {
    id: string;
    organizationId: string;
    tokenHash: string;
    recipientEmail: string;
    role: MembershipRole;
    status: string;
    createdBy: string;
    expiresAt: number;
  };
  issuer: {
    userId: string;
    organizationId: string;
    role: MembershipRole;
    status: string;
  };
  hasExistingMembership: boolean;
}

const identityFields = [
  "userId",
  "sessionId",
  "accountId",
  "googleSub",
  "identityVersion",
  "email",
  "emailVerified",
  "providerId",
  "sessionExpiresAt",
] as const;
const bindingFields = [
  "purpose",
  "userId",
  "sessionId",
  "accountId",
  "googleSub",
  "identityVersion",
  "organizationId",
  "invitationId",
  "recipientEmail",
] as const;

export function assertProofTime(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) throw new EmailProofError();
}

export function assertProofIdentity(identity: EmailProofIdentity) {
  if (!identity || typeof identity !== "object") throw new EmailProofError();
  for (const id of [identity.userId, identity.sessionId, identity.accountId])
    if (parseUuid(id) !== id) throw new EmailProofError();
  if (
    identity.providerId !== "google" ||
    identity.emailVerified !== true ||
    typeof identity.googleSub !== "string" ||
    !/^[\x21-\x7e]{1,255}$/.test(identity.googleSub) ||
    typeof identity.identityVersion !== "string" ||
    !/^[\x21-\x7e]{1,200}$/.test(identity.identityVersion) ||
    normalizeInvitationEmail(identity.email) !== identity.email
  )
    throw new EmailProofError();
  assertProofTime(identity.sessionExpiresAt);
}

/** Must receive current records read under the repository transaction/locks.
 * Recipient needs no prior membership; the issuer must still have authority.
 */
export function authorizeEmailProof(
  identity: EmailProofIdentity,
  context: EmailProofContext,
  invitationHash: string,
  now: number,
): EmailProofBinding {
  assertProofTime(now);
  assertProofIdentity(identity);
  assertProofIdentity(context.identity);
  const { invitation, issuer, organization } = context;
  for (const id of [organization.id, invitation.id, invitation.createdBy])
    if (parseUuid(id) !== id) throw new EmailProofError();
  assertProofTime(invitation.expiresAt);
  if (
    !identityFields.every((key) => identity[key] === context.identity[key]) ||
    identity.sessionExpiresAt <= now ||
    organization.status !== "ACTIVE" ||
    invitation.organizationId !== organization.id ||
    invitation.tokenHash !== invitationHash ||
    invitation.status !== "PENDING" ||
    invitation.expiresAt <= now ||
    normalizeInvitationEmail(invitation.recipientEmail) !==
      invitation.recipientEmail ||
    invitation.recipientEmail !== identity.email ||
    context.hasExistingMembership !== false ||
    issuer.userId !== invitation.createdBy ||
    issuer.organizationId !== organization.id ||
    issuer.status !== "ACTIVE" ||
    !membershipRoles.includes(invitation.role) ||
    !(
      issuer.role === "OWNER" ||
      (issuer.role === "ADMIN" && invitation.role === "OPERATOR")
    )
  )
    throw new EmailProofError();
  return {
    purpose: emailProofPolicy.purpose,
    userId: identity.userId,
    sessionId: identity.sessionId,
    accountId: identity.accountId,
    googleSub: identity.googleSub,
    identityVersion: identity.identityVersion,
    organizationId: organization.id,
    invitationId: invitation.id,
    recipientEmail: invitation.recipientEmail,
  };
}

export function sameEmailProofBinding(
  a: EmailProofBinding,
  b: EmailProofBinding,
) {
  return bindingFields.every((field) => a[field] === b[field]);
}

function assertBinding(binding: EmailProofBinding) {
  if (!binding || binding.purpose !== emailProofPolicy.purpose)
    throw new EmailProofError();
  for (const id of [
    binding.userId,
    binding.sessionId,
    binding.accountId,
    binding.organizationId,
    binding.invitationId,
  ])
    if (parseUuid(id) !== id) throw new EmailProofError();
  if (
    typeof binding.googleSub !== "string" ||
    !/^[\x21-\x7e]{1,255}$/.test(binding.googleSub) ||
    typeof binding.identityVersion !== "string" ||
    !/^[\x21-\x7e]{1,200}$/.test(binding.identityVersion) ||
    normalizeInvitationEmail(binding.recipientEmail) !== binding.recipientEmail
  )
    throw new EmailProofError();
}

export type EmailChallengeStatus =
  | "DELIVERY_PENDING"
  | "READY"
  | "CONSUMED"
  | "INVALIDATED"
  | "EXPIRED"
  | "LOCKED";
export function assertEmailChallengeTransition(from: unknown, to: unknown) {
  const allowed: readonly string[] = [
    "DELIVERY_PENDING:READY",
    "DELIVERY_PENDING:INVALIDATED",
    "DELIVERY_PENDING:EXPIRED",
    "READY:CONSUMED",
    "READY:INVALIDATED",
    "READY:EXPIRED",
    "READY:LOCKED",
  ];
  if (
    typeof from !== "string" ||
    typeof to !== "string" ||
    !allowed.includes(`${from}:${to}`)
  )
    throw new EmailProofError();
}
export interface EmailChallenge {
  id: string;
  binding: EmailProofBinding;
  digest: string;
  createdAt: number;
  expiresAt: number;
  attempts: number;
  status: EmailChallengeStatus;
}
export type EmailDeliveryOutcome = "DELIVERED" | "FAILED" | "UNKNOWN";

function assertChallengeRecord(challenge: EmailChallenge) {
  if (!challenge || typeof challenge !== "object") throw new EmailProofError();
  assertBinding(challenge.binding);
  assertProofTime(challenge.createdAt);
  assertProofTime(challenge.expiresAt);
  if (
    parseUuid(challenge.id) !== challenge.id ||
    !/^[0-9a-f]{64}$/.test(challenge.digest) ||
    challenge.expiresAt <= challenge.createdAt ||
    challenge.expiresAt - challenge.createdAt > emailProofPolicy.lifetimeMs ||
    !Number.isInteger(challenge.attempts) ||
    challenge.attempts < 0 ||
    challenge.attempts > emailProofPolicy.maxAttempts ||
    ![
      "DELIVERY_PENDING",
      "READY",
      "CONSUMED",
      "INVALIDATED",
      "EXPIRED",
      "LOCKED",
    ].includes(challenge.status)
  )
    throw new EmailProofError();
}

export function createEmailChallenge(
  id: string,
  binding: EmailProofBinding,
  digest: string,
  now: number,
  sessionExpiresAt: number,
  invitationExpiresAt: number,
): EmailChallenge {
  assertBinding(binding);
  if (parseUuid(id) !== id || !/^[0-9a-f]{64}$/.test(digest))
    throw new EmailProofError();
  for (const time of [now, sessionExpiresAt, invitationExpiresAt])
    assertProofTime(time);
  const expiresAt = Math.min(
    now + emailProofPolicy.lifetimeMs,
    sessionExpiresAt,
    invitationExpiresAt,
  );
  if (expiresAt <= now) throw new EmailProofError();
  return {
    id,
    binding: { ...binding },
    digest,
    createdAt: now,
    expiresAt,
    attempts: 0,
    status: "DELIVERY_PENDING",
  };
}

export function settleEmailChallenge(
  challenge: EmailChallenge,
  outcome: EmailDeliveryOutcome,
  now: number,
): EmailChallenge {
  assertProofTime(now);
  assertChallengeRecord(challenge);
  if (challenge.status !== "DELIVERY_PENDING") return challenge;
  return {
    ...challenge,
    status:
      now < challenge.createdAt || challenge.expiresAt <= now
        ? "EXPIRED"
        : outcome === "DELIVERED"
          ? "READY"
          : "INVALIDATED",
  };
}

export function verifyEmailChallenge(
  challenge: EmailChallenge,
  binding: EmailProofBinding,
  now: number,
  digestMatches: boolean,
): { challenge: EmailChallenge; accepted: boolean } {
  assertProofTime(now);
  assertChallengeRecord(challenge);
  assertBinding(binding);
  if (
    challenge.status !== "READY" ||
    !sameEmailProofBinding(challenge.binding, binding)
  )
    return { challenge, accepted: false };
  if (now < challenge.createdAt || now >= challenge.expiresAt)
    return { challenge: { ...challenge, status: "EXPIRED" }, accepted: false };
  if (
    !Number.isInteger(challenge.attempts) ||
    challenge.attempts < 0 ||
    challenge.attempts >= emailProofPolicy.maxAttempts
  )
    return { challenge: { ...challenge, status: "LOCKED" }, accepted: false };
  const attempts = challenge.attempts + 1;
  const accepted = digestMatches === true;
  return {
    accepted,
    challenge: {
      ...challenge,
      attempts,
      status: accepted
        ? "CONSUMED"
        : attempts >= emailProofPolicy.maxAttempts
          ? "LOCKED"
          : "READY",
    },
  };
}

export function parseEmailProofCode(value: unknown): string {
  // Canonical base64url encoding of exactly 32 bytes, including final padding bits.
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value)
  )
    throw new EmailProofError();
  return value;
}
