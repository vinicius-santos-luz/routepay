/** Test doubles only. No Pool, socket, mail transport, environment or durable data.
 * One JS mutex models serialization; it does NOT prove PostgreSQL locking or RLS.
 */
import {
  assertEmailChallengeTransition,
  type EmailChallenge,
  type EmailDeliveryOutcome,
  type EmailProofBinding,
  type EmailProofContext,
  type EmailProofIdentity,
} from "@/modules/organizations/domain/email-proof";
import {
  EmailProofCommitUnknown,
  type EmailProofDelivery,
  type EmailProofRepository,
  type EmailProofTransaction,
  type EmailProofRateLimiter,
} from "@/modules/organizations/application/email-proof-contracts";

const scope = (b: EmailProofBinding) =>
  JSON.stringify([b.purpose, b.userId, b.invitationId]);
interface State {
  contexts: Map<string, EmailProofContext>;
  challenges: Map<string, EmailChallenge>;
  current: Map<string, string>;
  memberships: Set<string>;
  buckets: Map<string, { start: number; last: number; count: number }>;
}
export class MemoryEmailProofRepository implements EmailProofRepository {
  state: State = {
    contexts: new Map(),
    challenges: new Map(),
    current: new Map(),
    memberships: new Set(),
    buckets: new Map(),
  };
  private queue = Promise.resolve();
  fault: "NONE" | "ROLLBACK" | "UNKNOWN_APPLIED" | "UNKNOWN_ROLLED_BACK" =
    "NONE";
  acceptFailure = false;
  transactionCount = 0;
  acceptanceCalls = 0;

  async transaction<T>(
    work: (tx: EmailProofTransaction) => Promise<T>,
  ): Promise<T> {
    const before = this.queue;
    let release!: () => void;
    this.queue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await before;
    this.transactionCount++;
    const draft = structuredClone(this.state);
    const fault = this.fault;
    this.fault = "NONE";
    const limits: EmailProofRateLimiter = {
      consumeAll: async (entries, now) => {
        const proposed = entries.map((limit) => {
          const stored = draft.buckets.get(limit.key);
          const bucket =
            !stored || now - stored.start >= limit.windowMs
              ? { start: now, last: 0, count: 0 }
              : stored;
          return { limit, bucket };
        });
        if (
          proposed.some(
            ({ limit, bucket }) =>
              now < bucket.start ||
              now < bucket.last ||
              bucket.count >= limit.max ||
              (bucket.count > 0 && now - bucket.last < limit.minIntervalMs),
          )
        )
          return false;
        for (const { limit, bucket } of proposed)
          draft.buckets.set(limit.key, {
            start: bucket.start,
            last: now,
            count: bucket.count + 1,
          });
        return true;
      },
    };
    const tx: EmailProofTransaction = {
      limits,
      context: async (identity, hash) => {
        const context = draft.contexts.get(hash);
        return context &&
          context.identity.sessionId === identity.sessionId &&
          context.identity.userId === identity.userId
          ? structuredClone(context)
          : null;
      },
      current: async (binding) => {
        const id = draft.current.get(scope(binding));
        const record = id ? draft.challenges.get(id) : null;
        return record ? structuredClone(record) : null;
      },
      replace: async (challenge) => {
        if (draft.challenges.has(challenge.id))
          throw new Error("SIMULATED_DUPLICATE");
        const previousId = draft.current.get(scope(challenge.binding));
        const previous = previousId ? draft.challenges.get(previousId) : null;
        if (previous && ["READY", "DELIVERY_PENDING"].includes(previous.status))
          draft.challenges.set(previous.id, {
            ...previous,
            status: "INVALIDATED",
          });
        draft.challenges.set(challenge.id, structuredClone(challenge));
        draft.current.set(scope(challenge.binding), challenge.id);
      },
      save: async (challenge) => {
        const previous = draft.challenges.get(challenge.id);
        if (
          !previous ||
          draft.current.get(scope(challenge.binding)) !== challenge.id
        )
          throw new Error("SIMULATED_STALE_WRITE");
        if (previous.status !== challenge.status)
          assertEmailChallengeTransition(previous.status, challenge.status);
        draft.challenges.set(challenge.id, structuredClone(challenge));
      },
      acceptInvitation: async (binding, now) => {
        this.acceptanceCalls++;
        if (this.acceptFailure) throw new Error("SIMULATED_BUSINESS_FAILURE");
        const context = [...draft.contexts.values()].find(
          (c) => c.invitation.id === binding.invitationId,
        );
        const key = JSON.stringify([binding.organizationId, binding.userId]);
        if (
          !context ||
          context.invitation.status !== "PENDING" ||
          context.invitation.expiresAt <= now ||
          draft.memberships.has(key)
        )
          throw new Error("SIMULATED_BUSINESS_CONFLICT");
        context.invitation.status = "ACCEPTED";
        context.hasExistingMembership = true;
        draft.memberships.add(key);
      },
    };
    try {
      const result = await work(tx);
      if (fault === "ROLLBACK") throw new Error("SIMULATED_ROLLBACK");
      if (fault !== "UNKNOWN_ROLLED_BACK") this.state = draft;
      if (fault === "UNKNOWN_APPLIED" || fault === "UNKNOWN_ROLLED_BACK")
        throw new EmailProofCommitUnknown();
      return result;
    } finally {
      release();
    }
  }
}

export class FakeEmailProofDelivery implements EmailProofDelivery {
  /** Captured secrets exist only in synthetic test memory. Never use this in app. */
  readonly messages: Array<{
    recipient: string;
    code: string;
    expiresAt: number;
  }> = [];
  outcome: EmailDeliveryOutcome | "THROW" = "DELIVERED";
  beforeReturn: (() => Promise<void>) | null = null;
  async send(message: {
    recipient: string;
    code: string;
    expiresAt: number;
  }): Promise<EmailDeliveryOutcome> {
    this.messages.push({ ...message });
    if (this.beforeReturn) await this.beforeReturn();
    if (this.outcome === "THROW")
      throw new Error("SIMULATED_SENSITIVE_TRANSPORT_DETAIL");
    return this.outcome;
  }
}

export const proofNow = Date.UTC(2026, 10, 15, 12);
export const proofInvitationToken = "I".repeat(42) + "A";
export function proofIdentity(): EmailProofIdentity {
  return {
    userId: "11111111-1111-4111-8111-111111111111",
    sessionId: "22222222-2222-4222-8222-222222222222",
    accountId: "33333333-3333-4333-8333-333333333333",
    googleSub: "synthetic-google-subject",
    identityVersion: "synthetic-identity-v1",
    email: "synthetic.recipient+proof@example.invalid",
    emailVerified: true,
    providerId: "google",
    sessionExpiresAt: proofNow + 3_600_000,
  };
}
export function proofContext(hash: string): EmailProofContext {
  return {
    identity: proofIdentity(),
    organization: {
      id: "44444444-4444-4444-8444-444444444444",
      status: "ACTIVE",
    },
    invitation: {
      id: "55555555-5555-4555-8555-555555555555",
      organizationId: "44444444-4444-4444-8444-444444444444",
      tokenHash: hash,
      recipientEmail: proofIdentity().email,
      role: "OPERATOR",
      status: "PENDING",
      createdBy: "66666666-6666-4666-8666-666666666666",
      expiresAt: proofNow + 3_600_000,
    },
    issuer: {
      userId: "66666666-6666-4666-8666-666666666666",
      organizationId: "44444444-4444-4444-8444-444444444444",
      role: "OWNER",
      status: "ACTIVE",
    },
    hasExistingMembership: false,
  };
}
