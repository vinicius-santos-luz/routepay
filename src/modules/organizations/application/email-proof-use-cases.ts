import {
  authorizeEmailProof,
  createEmailChallenge,
  emailProofPolicy,
  parseEmailProofCode,
  sameEmailProofBinding,
  settleEmailChallenge,
  verifyEmailChallenge,
  type EmailProofBinding,
  type EmailProofIdentity,
} from "../domain/email-proof";
import { parseInvitationToken } from "../domain/invitations";
import {
  EmailProofCommitUnknown,
  type EmailProofClock,
  type EmailProofDelivery,
  type EmailProofDiagnostics,
  type EmailProofIdentityReader,
  type EmailProofRateLimit,
  type EmailProofRepository,
  type EmailProofSecrets,
  type EmailProofTransaction,
} from "./email-proof-contracts";

export interface EmailProofDependencies {
  identity: EmailProofIdentityReader;
  repository: EmailProofRepository;
  delivery: EmailProofDelivery;
  secrets: EmailProofSecrets;
  clock: EmailProofClock;
  diagnostics: EmailProofDiagnostics;
}

function rateLimits(
  action: "SEND" | "VERIFY",
  binding: EmailProofBinding,
): EmailProofRateLimit[] {
  const windowMs = emailProofPolicy.rateWindowMs;
  const key = (scope: string, value: string) =>
    JSON.stringify([emailProofPolicy.purpose, action, scope, value]);
  if (action === "VERIFY")
    return [
      { key: key("USER", binding.userId), max: 20, windowMs, minIntervalMs: 0 },
      {
        key: key("INVITATION", binding.invitationId),
        max: 10,
        windowMs,
        minIntervalMs: 0,
      },
    ];
  return [
    { key: key("USER", binding.userId), max: 5, windowMs, minIntervalMs: 0 },
    {
      key: key("RECIPIENT", binding.recipientEmail),
      max: 3,
      windowMs,
      minIntervalMs: 0,
    },
    {
      key: key("ORGANIZATION", binding.organizationId),
      max: 30,
      windowMs,
      minIntervalMs: 0,
    },
    { key: key("GLOBAL", "DELIVERY"), max: 100, windowMs, minIntervalMs: 0 },
    {
      key: key(
        "RESEND",
        JSON.stringify([binding.userId, binding.invitationId]),
      ),
      max: 3,
      windowMs,
      minIntervalMs: emailProofPolicy.resendCooldownMs,
    },
  ];
}

/** Offline foundation only: no production composition, routes or Server Actions.
 * Identity is server-read. The adapter must repeat current authorization under locks.
 */
export function emailProofUseCases(deps: EmailProofDependencies) {
  function report(code: Parameters<EmailProofDiagnostics["record"]>[0]) {
    try {
      deps.diagnostics.record(code);
    } catch {
      /* Diagnostics never change committed outcomes. */
    }
  }
  function failed(error: unknown) {
    report(
      error instanceof EmailProofCommitUnknown
        ? "COMMIT_UNKNOWN"
        : "UNAVAILABLE",
    );
  }
  async function authorized(
    tx: EmailProofTransaction,
    identity: EmailProofIdentity,
    hash: string,
  ) {
    const context = await tx.context(identity, hash);
    if (!context) return null;
    const now = deps.clock.now();
    const binding = authorizeEmailProof(identity, context, hash, now);
    return { context, binding, now };
  }
  return {
    /** Same response for invalid, unauthorized, throttled, sent, failed or unknown.
     * No code, recipient or challenge identifier is returned to the requester.
     */
    async request(
      invitationToken: unknown,
    ): Promise<{ status: "REQUEST_RECEIVED" }> {
      try {
        const identity = await deps.identity();
        const hash = deps.secrets.invitationHash(
          parseInvitationToken(invitationToken),
        );
        if (!identity) return { status: "REQUEST_RECEIVED" };
        const issued = await deps.repository.transaction(async (tx) => {
          const access = await authorized(tx, identity, hash);
          if (
            !access ||
            !(await tx.limits.consumeAll(
              rateLimits("SEND", access.binding),
              access.now,
            ))
          )
            return null;
          const code = parseEmailProofCode(deps.secrets.issue());
          // Separate random draw. Never derive the code from the invitation token.
          if (code === invitationToken)
            throw new Error("EMAIL_PROOF_UNAVAILABLE");
          const challenge = createEmailChallenge(
            deps.secrets.id(),
            access.binding,
            deps.secrets.derive(code, access.binding),
            access.now,
            access.context.identity.sessionExpiresAt,
            access.context.invitation.expiresAt,
          );
          await tx.replace(challenge);
          return { code, challenge };
        });
        // An uncertain reservation COMMIT never reaches delivery. No automatic retry.
        if (!issued) return { status: "REQUEST_RECEIVED" };
        let outcome: "DELIVERED" | "FAILED" | "UNKNOWN" = "UNKNOWN";
        try {
          const result = await deps.delivery.send({
            recipient: issued.challenge.binding.recipientEmail,
            code: issued.code,
            expiresAt: issued.challenge.expiresAt,
          });
          outcome =
            result === "DELIVERED" || result === "FAILED" ? result : "UNKNOWN";
        } catch {
          /* A thrown transport error cannot prove non-delivery. */
        }
        if (outcome !== "DELIVERED")
          report(outcome === "FAILED" ? "DELIVERY_FAILED" : "DELIVERY_UNKNOWN");
        await deps.repository.transaction(async (tx) => {
          const access = await authorized(tx, identity, hash);
          const current = await tx.current(issued.challenge.binding);
          if (!current || current.id !== issued.challenge.id) return;
          if (
            !access ||
            !sameEmailProofBinding(current.binding, access.binding)
          ) {
            await tx.save({ ...current, status: "INVALIDATED" });
            return;
          }
          await tx.save(settleEmailChallenge(current, outcome, access.now));
        });
      } catch (error) {
        failed(error);
      }
      return { status: "REQUEST_RECEIVED" };
    },

    /** Simulated acceptance until a separately reviewed SQL adapter/0005 exists.
     * Rejections return normally so failed attempts/rate debits COMMIT, not rollback.
     */
    async verifyAndAccept(
      invitationToken: unknown,
      code: unknown,
    ): Promise<"ACCEPTED" | "NOT_COMPLETED" | "RESULT_UNKNOWN"> {
      try {
        const identity = await deps.identity();
        const hash = deps.secrets.invitationHash(
          parseInvitationToken(invitationToken),
        );
        if (!identity) return "NOT_COMPLETED";
        return await deps.repository.transaction(async (tx) => {
          const access = await authorized(tx, identity, hash);
          if (
            !access ||
            !(await tx.limits.consumeAll(
              rateLimits("VERIFY", access.binding),
              access.now,
            ))
          )
            return "NOT_COMPLETED";
          const challenge = await tx.current(access.binding);
          if (
            !challenge ||
            !sameEmailProofBinding(challenge.binding, access.binding)
          )
            return "NOT_COMPLETED";
          let matches = false;
          try {
            matches = deps.secrets.matches(
              challenge.digest,
              deps.secrets.derive(parseEmailProofCode(code), access.binding),
            );
          } catch {
            /* Malformed codes count as attempts. */
          }
          const checked = verifyEmailChallenge(
            challenge,
            access.binding,
            access.now,
            matches,
          );
          await tx.save(checked.challenge);
          if (!checked.accepted) return "NOT_COMPLETED";
          // Re-read after potentially awaited verification work and just before mutation.
          const final = await authorized(tx, identity, hash);
          if (
            !final ||
            !sameEmailProofBinding(final.binding, access.binding) ||
            final.now < challenge.createdAt ||
            final.now >= challenge.expiresAt
          )
            throw new Error("EMAIL_PROOF_UNAVAILABLE");
          await tx.acceptInvitation(access.binding, final.now);
          return "ACCEPTED";
        });
      } catch (error) {
        failed(error);
        return error instanceof EmailProofCommitUnknown
          ? "RESULT_UNKNOWN"
          : "NOT_COMPLETED";
      }
    },
  };
}
