/** Stage A simulation only. No JWT parsing/signature verification, OAuth transport,
 * persistence or authorization capability. Never import this from application code.
 * Claims below are synthetic inputs; a positive result is NOT an identity proof.
 */
import { normalizeInvitationEmail } from "../../src/modules/organizations/domain/invitations";

export const offlineStepUpPolicy = {
  lifetimeSeconds: 300,
  futureClockSkewSeconds: 30,
} as const;

export interface SyntheticBinding {
  sessionId: string;
  userId: string;
  accountId: string;
  googleSub: string;
  organizationId: string;
  invitationId: string;
  recipientEmail: string;
}

export interface SyntheticChallenge {
  binding: SyntheticBinding;
  clientId: string;
  nonce: string;
  createdAt: number;
  expiresAt: number;
  status: "PENDING" | "CONSUMED" | "INVALIDATED";
}

export interface SyntheticCurrentContext {
  binding: SyntheticBinding;
  providerId: string;
  localEmail: string;
  localEmailVerified: boolean;
  sessionExpiresAt: number;
  invitationExpiresAt: number;
}

export type OfflineRejection =
  | "INPUT_INVALID"
  | "BINDING_INVALID"
  | "CHALLENGE_UNAVAILABLE"
  | "SESSION_UNAVAILABLE"
  | "INVITATION_UNAVAILABLE"
  | "ISSUER_INVALID"
  | "AUDIENCE_INVALID"
  | "NONCE_INVALID"
  | "SUBJECT_INVALID"
  | "TOKEN_TIME_INVALID"
  | "AUTH_TIME_INVALID"
  | "EMAIL_INVALID"
  | "EMAIL_AUTHORITY_INVALID";

export type OfflineEvaluation =
  | { simulation: "REJECTED"; code: OfflineRejection }
  | { simulation: "CLAIMS_ACCEPTABLE"; expiresAt: number };

const bindingFields = [
  "sessionId",
  "userId",
  "accountId",
  "googleSub",
  "organizationId",
  "invitationId",
  "recipientEmail",
] as const;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function text(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
function timestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function epochSeconds(value: unknown): value is number {
  return timestamp(value) && Number.isSafeInteger(value * 1000);
}
function canonicalEmail(value: unknown): string | null {
  try {
    return normalizeInvitationEmail(value);
  } catch {
    return null;
  }
}
function hostedDomain(value: unknown): boolean {
  // Validate syntax, not a claim of Workspace ownership. Only a future verified
  // Google signature can attest hd; email and hd may use different domain aliases.
  return (
    text(value) && canonicalEmail(`fixture@${value}`) === `fixture@${value}`
  );
}
function reject(code: OfflineRejection): OfflineEvaluation {
  return { simulation: "REJECTED", code };
}

/** All context is synthetic server state, never browser-supplied identity.
 * This deliberately does NOT consume evidence or claim concurrent replay safety.
 */
export function evaluateSyntheticGoogleClaims(
  claims: unknown,
  challenge: SyntheticChallenge,
  current: SyntheticCurrentContext,
  now: number,
): OfflineEvaluation {
  if (!record(claims) || !timestamp(now)) return reject("INPUT_INVALID");
  if (
    !bindingFields.every(
      (field) =>
        text(challenge.binding[field]) &&
        challenge.binding[field] === current.binding[field],
    ) ||
    current.providerId !== "google" ||
    current.localEmailVerified !== true ||
    !text(challenge.clientId) ||
    !text(challenge.nonce)
  )
    return reject("BINDING_INVALID");
  const skew = offlineStepUpPolicy.futureClockSkewSeconds * 1000;
  const lifetime = offlineStepUpPolicy.lifetimeSeconds * 1000;
  if (
    challenge.status !== "PENDING" ||
    !timestamp(challenge.createdAt) ||
    !timestamp(challenge.expiresAt) ||
    challenge.createdAt > now + skew ||
    challenge.expiresAt <= challenge.createdAt ||
    challenge.expiresAt > challenge.createdAt + lifetime ||
    challenge.expiresAt <= now
  )
    return reject("CHALLENGE_UNAVAILABLE");
  if (!timestamp(current.sessionExpiresAt) || current.sessionExpiresAt <= now)
    return reject("SESSION_UNAVAILABLE");
  if (
    !timestamp(current.invitationExpiresAt) ||
    current.invitationExpiresAt <= now
  )
    return reject("INVITATION_UNAVAILABLE");
  if (
    claims.iss !== "https://accounts.google.com" &&
    claims.iss !== "accounts.google.com"
  )
    return reject("ISSUER_INVALID");
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (
    audience.length === 0 ||
    !audience.every(text) ||
    new Set(audience).size !== audience.length ||
    !audience.includes(challenge.clientId) ||
    (audience.length > 1 && claims.azp !== challenge.clientId) ||
    (Object.hasOwn(claims, "azp") && claims.azp !== challenge.clientId)
  )
    return reject("AUDIENCE_INVALID");
  if (claims.nonce !== challenge.nonce) return reject("NONCE_INVALID");
  if (
    !text(claims.sub) ||
    !/^[\x21-\x7e]{1,255}$/.test(claims.sub) ||
    claims.sub !== challenge.binding.googleSub
  )
    return reject("SUBJECT_INVALID");
  if (
    !epochSeconds(claims.iat) ||
    !epochSeconds(claims.exp) ||
    claims.iat * 1000 > now + skew ||
    claims.iat * 1000 < challenge.createdAt - skew ||
    claims.exp <= claims.iat ||
    claims.exp * 1000 <= now ||
    (Object.hasOwn(claims, "nbf") &&
      (!epochSeconds(claims.nbf) || claims.nbf * 1000 > now))
  )
    return reject("TOKEN_TIME_INVALID");
  if (
    !epochSeconds(claims.auth_time) ||
    claims.auth_time * 1000 > now + skew ||
    claims.auth_time >
      claims.iat + offlineStepUpPolicy.futureClockSkewSeconds ||
    claims.auth_time * 1000 + lifetime <= now
  )
    return reject("AUTH_TIME_INVALID");
  const email = canonicalEmail(claims.email);
  if (
    claims.email_verified !== true ||
    !email ||
    email !== challenge.binding.recipientEmail ||
    email !== canonicalEmail(current.localEmail)
  )
    return reject("EMAIL_INVALID");
  const hasHostedDomain = Object.hasOwn(claims, "hd");
  if (
    (hasHostedDomain && !hostedDomain(claims.hd)) ||
    (!email.endsWith("@gmail.com") && !hasHostedDomain)
  )
    return reject("EMAIL_AUTHORITY_INVALID");
  return {
    simulation: "CLAIMS_ACCEPTABLE",
    expiresAt: Math.min(
      now + lifetime,
      claims.auth_time * 1000 + lifetime,
      claims.exp * 1000,
      challenge.expiresAt,
      current.sessionExpiresAt,
      current.invitationExpiresAt,
    ),
  };
}
