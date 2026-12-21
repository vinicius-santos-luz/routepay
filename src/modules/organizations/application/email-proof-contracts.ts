import type {
  EmailChallenge,
  EmailDeliveryOutcome,
  EmailProofBinding,
  EmailProofContext,
  EmailProofIdentity,
} from "../domain/email-proof";

export interface EmailProofClock {
  now(): number;
}
export type EmailProofIdentityReader = () => Promise<EmailProofIdentity | null>;

/** Raw code is an ephemeral secret delivered only to this server-side port.
 * No invitation secret, login cookie, provider access token or URL belongs here.
 * DELIVERED means accepted by the delivery adapter, NOT read by the recipient.
 * Actual possession is demonstrated only when the user returns the separate code.
 */
export interface EmailProofDelivery {
  send(
    message: Readonly<{ recipient: string; code: string; expiresAt: number }>,
  ): Promise<EmailDeliveryOutcome>;
}
export interface EmailProofSecrets {
  issue(): string;
  id(): string;
  invitationHash(token: string): string;
  derive(code: string, binding: EmailProofBinding): string;
  matches(storedDigest: string, candidateDigest: string): boolean;
}
export interface EmailProofRateLimit {
  /** Opaque internal key. Future storage must restrict access/retention. */
  key: string;
  max: number;
  windowMs: number;
  minIntervalMs: number;
}
export interface EmailProofRateLimiter {
  /** Check/reserve ALL buckets atomically in the same repository transaction.
   * Refusal must not partially debit buckets. Never reset counters on resend.
   */
  consumeAll(
    limits: readonly EmailProofRateLimit[],
    now: number,
  ): Promise<boolean>;
}

export interface EmailProofTransaction {
  readonly limits: EmailProofRateLimiter;
  /** Fresh session/account/user/invitation/issuer checks under ordered locks.
   * Missing, deleted or revoked identity must return null. No custom-GUC-only auth.
   */
  context(
    identity: EmailProofIdentity,
    invitationHash: string,
  ): Promise<EmailProofContext | null>;
  /** One current challenge per user+invitation+purpose, across sessions. */
  current(binding: EmailProofBinding): Promise<EmailChallenge | null>;
  /** Atomically supersede the previous challenge, including a pending delivery. */
  replace(challenge: EmailChallenge): Promise<void>;
  /** Compare expected id/state under lock; never resurrect a superseded challenge. */
  save(challenge: EmailChallenge): Promise<void>;
  /** Business mutation AND consumed challenge must commit together; recheck expiry
   * and issuer/session authority after locks. Never invoke legacy acceptance as app.
   */
  acceptInvitation(binding: EmailProofBinding, now: number): Promise<void>;
}
export interface EmailProofRepository {
  /** No automatic retries. Reject on rollback; distinguish uncertain COMMIT. */
  transaction<T>(work: (tx: EmailProofTransaction) => Promise<T>): Promise<T>;
}

/** Internal adapter signal only, with no driver message/cause or sensitive data. */
export class EmailProofCommitUnknown extends Error {
  constructor() {
    super("EMAIL_PROOF_COMMIT_UNKNOWN");
    this.name = "EmailProofCommitUnknown";
  }
}
export type EmailProofDiagnostic =
  "DELIVERY_FAILED" | "DELIVERY_UNKNOWN" | "COMMIT_UNKNOWN" | "UNAVAILABLE";
export interface EmailProofDiagnostics {
  /** Only a closed code, never exceptions, codes, recipients, bindings or payloads. */
  record(code: EmailProofDiagnostic): void;
}
