import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { emailProofSecrets } from "@/modules/organizations/infrastructure/email-proof-secrets";
import { emailProofUseCases } from "@/modules/organizations/application/email-proof-use-cases";
import {
  EmailProofError,
  assertEmailChallengeTransition,
  authorizeEmailProof,
  createEmailChallenge,
  emailProofPolicy,
  parseEmailProofCode,
  settleEmailChallenge,
  verifyEmailChallenge,
  type EmailProofBinding,
  type EmailProofIdentity,
} from "@/modules/organizations/domain/email-proof";
import {
  emailProofAcceptanceMessage,
  emailProofRequestMessage,
} from "@/modules/organizations/presentation/email-proof-messages";
import {
  FakeEmailProofDelivery,
  MemoryEmailProofRepository,
  proofContext,
  proofIdentity,
  proofInvitationToken,
  proofNow,
} from "../fixtures/email-proof";

function harness() {
  const repository = new MemoryEmailProofRepository();
  const delivery = new FakeEmailProofDelivery();
  const clock = {
    value: proofNow,
    now() {
      return this.value;
    },
  };
  const hash = emailProofSecrets.invitationHash(proofInvitationToken);
  repository.state.contexts.set(hash, proofContext(hash));
  const state: { identity: EmailProofIdentity | null } = {
    identity: proofIdentity(),
  };
  const diagnostics = { record: vi.fn() };
  const deps = {
    repository,
    delivery,
    clock,
    secrets: emailProofSecrets,
    identity: async () => state.identity,
    diagnostics,
  };
  const useCases = emailProofUseCases(deps);
  return {
    repository,
    delivery,
    clock,
    state,
    diagnostics,
    deps,
    useCases,
    hash,
    context: () => repository.state.contexts.get(hash)!,
    current: () => [...repository.state.challenges.values()].at(-1)!,
  };
}
async function issue(h = harness()) {
  expect(await h.useCases.request(proofInvitationToken)).toEqual({
    status: "REQUEST_RECEIVED",
  });
  expect(h.delivery.messages).toHaveLength(1);
  return { h, code: h.delivery.messages[0]!.code };
}

describe("segredos independentes e domínio de desafios", () => {
  it("usa códigos CSPRNG de 32 bytes canônicos; amostragem não prova entropia estatística", () => {
    const codes = Array.from({ length: 128 }, () => emailProofSecrets.issue());
    expect(new Set(codes).size).toBe(128);
    for (const code of codes) {
      expect(parseEmailProofCode(code)).toBe(code);
      expect(Buffer.from(code, "base64url")).toHaveLength(32);
      expect(Buffer.from(code, "base64url").toString("base64url")).toBe(code);
      expect(code).not.toBe(proofInvitationToken);
    }
  });
  it("separa hash do convite, código e todos os vínculos; comparação rejeita digest malformado", () => {
    const h = harness();
    const binding = authorizeEmailProof(
      proofIdentity(),
      h.context(),
      h.hash,
      proofNow,
    );
    const code = emailProofSecrets.issue();
    const digest = emailProofSecrets.derive(code, binding);
    expect(digest).not.toBe(emailProofSecrets.invitationHash(code));
    expect(emailProofSecrets.matches(digest, digest)).toBe(true);
    expect(emailProofSecrets.matches(digest, "x")).toBe(false);
    for (const field of Object.keys(binding) as Array<
      keyof EmailProofBinding
    >) {
      const changed = { ...binding, [field]: "different-synthetic-binding" };
      expect(
        emailProofSecrets.matches(
          digest,
          emailProofSecrets.derive(code, changed),
        ),
      ).toBe(false);
    }
  });
  it.each([
    null,
    undefined,
    {},
    [],
    123,
    "123456",
    "x".repeat(43),
    "A".repeat(42) + "B",
    "A".repeat(43) + "\n",
  ])("rejeita códigos curtos/não canônicos/runtime inválido %#", (value) => {
    expect(() => parseEmailProofCode(value)).toThrow(EmailProofError);
  });
  it.each([
    ["DELIVERY_PENDING", "READY"],
    ["DELIVERY_PENDING", "INVALIDATED"],
    ["READY", "CONSUMED"],
    ["READY", "LOCKED"],
    ["READY", "EXPIRED"],
  ])("permite transição %s → %s", (from, to) => {
    expect(() => assertEmailChallengeTransition(from, to)).not.toThrow();
  });
  it.each([
    "CONSUMED",
    "INVALIDATED",
    "EXPIRED",
    "LOCKED",
    "__proto__",
    "constructor",
    null,
    Symbol("invalid"),
  ])("não ressuscita estado terminal/inválido %#", (from) => {
    expect(() => assertEmailChallengeTransition(from, "READY")).toThrow(
      EmailProofError,
    );
  });
  it("cria pendente; limita TTL ao convite/sessão e não aceita retorno de envio tardio", () => {
    const h = harness();
    const binding = authorizeEmailProof(
      proofIdentity(),
      h.context(),
      h.hash,
      proofNow,
    );
    const row = createEmailChallenge(
      emailProofSecrets.id(),
      binding,
      "a".repeat(64),
      proofNow,
      proofNow + 2000,
      proofNow + 1000,
    );
    expect(row.expiresAt).toBe(proofNow + 1000);
    expect(verifyEmailChallenge(row, binding, proofNow, true).accepted).toBe(
      false,
    );
    expect(settleEmailChallenge(row, "DELIVERED", proofNow + 1000).status).toBe(
      "EXPIRED",
    );
  });
});

describe("casos de uso offline, sessão Google mais posse independente de e-mail", () => {
  it("recusa fornecedor de segredos que reutiliza o link original", async () => {
    const h = harness();
    const useCases = emailProofUseCases({
      ...h.deps,
      secrets: { ...emailProofSecrets, issue: () => proofInvitationToken },
    });
    expect(await useCases.request(proofInvitationToken)).toEqual({
      status: "REQUEST_RECEIVED",
    });
    expect(h.delivery.messages).toHaveLength(0);
    expect(h.repository.state.challenges.size).toBe(0);
  });
  it.each([
    { expiresAt: NaN },
    { expiresAt: Infinity },
    { expiresAt: "invalid" },
    { createdAt: null },
    { expiresAt: proofNow + 300_001 },
    { attempts: -1 },
    { status: "constructor" },
  ])("nega registro de desafio incompatível em runtime %#", async (change) => {
    const { h, code } = await issue();
    Object.assign(h.current(), change);
    expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
      "NOT_COMPLETED",
    );
    expect(h.repository.state.memberships.size).toBe(0);
  });
  it.each(["USER", "RECIPIENT", "ORGANIZATION", "GLOBAL"])(
    "aplica o bucket %s sem débito parcial",
    async (scope) => {
      const h = harness();
      await issue(h);
      h.clock.value += 60_000;
      const limits: Record<string, number> = {
        USER: 5,
        RECIPIENT: 3,
        ORGANIZATION: 30,
        GLOBAL: 100,
      };
      const key = [...h.repository.state.buckets.keys()].find(
        (candidate) => JSON.parse(candidate)[2] === scope,
      )!;
      h.repository.state.buckets.get(key)!.count = limits[scope]!;
      const before = structuredClone(h.repository.state.buckets);
      await h.useCases.request(proofInvitationToken);
      expect(h.delivery.messages).toHaveLength(1);
      expect(h.repository.state.buckets).toEqual(before);
    },
  );
  it("entrega apenas ao destinatário do convite e persiste somente o derivado", async () => {
    const { h, code } = await issue();
    expect(h.delivery.messages[0]!.recipient).toBe(proofIdentity().email);
    expect(h.current().status).toBe("READY");
    expect(h.current().expiresAt).toBe(proofNow + 300_000);
    expect(h.current().digest).not.toBe(h.hash);
    expect(
      JSON.stringify([...h.repository.state.challenges.values()]),
    ).not.toContain(code);
    expect(
      await h.useCases.verifyAndAccept(
        proofInvitationToken,
        proofInvitationToken,
      ),
    ).toBe("NOT_COMPLETED");
    expect(h.repository.state.memberships.size).toBe(0);
    expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
      "ACCEPTED",
    );
    expect(h.current().status).toBe("CONSUMED");
    expect(h.context().invitation.status).toBe("ACCEPTED");
    expect(h.repository.state.memberships.size).toBe(1);
    expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
      "NOT_COMPLETED",
    );
    expect(h.repository.state.memberships.size).toBe(1);
  });
  it("nega ausência de sessão mesmo com código correto", async () => {
    const { h, code } = await issue();
    h.state.identity = null;
    expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
      "NOT_COMPLETED",
    );
    expect(h.current().status).toBe("READY");
  });
  it.each([
    "userId",
    "sessionId",
    "accountId",
    "googleSub",
    "identityVersion",
    "email",
  ] as const)(
    "nega identidade alterada %s, inclusive quando o leitor acompanha a mudança",
    async (field) => {
      const { h, code } = await issue();
      const change =
        field === "email"
          ? "another@example.invalid"
          : ["userId", "sessionId", "accountId"].includes(field)
            ? "77777777-7777-4777-8777-777777777777"
            : "synthetic-changed";
      h.state.identity = { ...proofIdentity(), [field]: change };
      h.context().identity = { ...h.state.identity };
      if (field === "email") h.context().invitation.recipientEmail = change;
      expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
        "NOT_COMPLETED",
      );
      expect(h.repository.state.memberships.size).toBe(0);
    },
  );
  it.each(["organizationId", "invitationId"] as const)(
    "nega vínculo cruzado %s",
    async (field) => {
      const { h, code } = await issue();
      const changed = "77777777-7777-4777-8777-777777777777";
      if (field === "organizationId") {
        h.context().organization.id = changed;
        h.context().invitation.organizationId = changed;
        h.context().issuer.organizationId = changed;
      } else h.context().invitation.id = changed;
      expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
        "NOT_COMPLETED",
      );
    },
  );
  it.each(["REVOKED", "ACCEPTED", "EXPIRED"])(
    "nega convite %s",
    async (status) => {
      const { h, code } = await issue();
      h.context().invitation.status = status;
      expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
        "NOT_COMPLETED",
      );
    },
  );
  it.each([
    "organization",
    "issuer",
    "role",
    "membership",
    "email",
    "provider",
    "verified",
    "expiredSession",
    "deletedSession",
    "expiredInvitation",
  ])("revalida autorização atual antes do consumo: %s", async (condition) => {
    const { h, code } = await issue();
    switch (condition) {
      case "organization":
        h.context().organization.status = "INACTIVE";
        break;
      case "issuer":
        h.context().issuer.status = "REMOVED";
        break;
      case "role":
        h.context().issuer.role = "OPERATOR";
        break;
      case "membership":
        h.context().hasExistingMembership = true;
        break;
      case "email":
        h.context().invitation.recipientEmail = "other@example.invalid";
        break;
      case "provider":
        h.context().identity.providerId = "other";
        break;
      case "verified":
        h.context().identity.emailVerified = false;
        break;
      case "expiredSession":
        h.clock.value = proofIdentity().sessionExpiresAt;
        break;
      case "deletedSession":
        h.repository.state.contexts.clear();
        break;
      case "expiredInvitation":
        h.context().invitation.expiresAt = h.clock.value;
        break;
    }
    expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
      "NOT_COMPLETED",
    );
    expect(h.repository.state.memberships.size).toBe(0);
  });
  it("ADMIN só continua autorizado a conceder OPERATOR", async () => {
    const h = harness();
    h.context().issuer.role = "ADMIN";
    const { code } = await issue(h);
    h.context().invitation.role = "OWNER";
    expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
      "NOT_COMPLETED",
    );
  });
  it.each([300_000, 300_001, -1])(
    "nega prazo exato/vencido/relógio regressivo: %s",
    async (delta) => {
      const { h, code } = await issue();
      h.clock.value = proofNow + delta;
      expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
        "NOT_COMPLETED",
      );
      expect(h.repository.state.memberships.size).toBe(0);
    },
  );
  it("aceita antes do limite e exige nova prova após reenvio", async () => {
    const { h, code: old } = await issue();
    h.clock.value += 60_000;
    await h.useCases.request(proofInvitationToken);
    const next = h.delivery.messages[1]!.code;
    expect(next).not.toBe(old);
    expect([...h.repository.state.challenges.values()][0]!.status).toBe(
      "INVALIDATED",
    );
    expect(await h.useCases.verifyAndAccept(proofInvitationToken, old)).toBe(
      "NOT_COMPLETED",
    );
    h.clock.value += 299_999;
    expect(await h.useCases.verifyAndAccept(proofInvitationToken, next)).toBe(
      "ACCEPTED",
    );
  });
  it("persiste tentativas inválidas e bloqueia após cinco, inclusive código malformado", async () => {
    const { h, code } = await issue();
    for (let i = 0; i < emailProofPolicy.maxAttempts; i++)
      expect(
        await h.useCases.verifyAndAccept(
          proofInvitationToken,
          i % 2 ? null : "invalid",
        ),
      ).toBe("NOT_COMPLETED");
    expect(h.current().attempts).toBe(5);
    expect(h.current().status).toBe("LOCKED");
    expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
      "NOT_COMPLETED",
    );
  });
  it("cooldown e quota sobrevivem a reenvios; recusa não debita parcialmente", async () => {
    const h = harness();
    await h.useCases.request(proofInvitationToken);
    const before = structuredClone(h.repository.state.buckets);
    await h.useCases.request(proofInvitationToken);
    expect(h.repository.state.buckets).toEqual(before);
    for (let i = 0; i < 3; i++) {
      h.clock.value += 60_000;
      await h.useCases.request(proofInvitationToken);
    }
    expect(h.delivery.messages).toHaveLength(3);
  });
  it("limite agregado de validação não é reiniciado por novos desafios", async () => {
    const h = harness();
    for (let resend = 0; resend < 2; resend++) {
      await h.useCases.request(proofInvitationToken);
      for (let i = 0; i < 5; i++)
        await h.useCases.verifyAndAccept(proofInvitationToken, "invalid");
      h.clock.value += 60_000;
    }
    await h.useCases.request(proofInvitationToken);
    const code = h.delivery.messages.at(-1)!.code;
    expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
      "NOT_COMPLETED",
    );
    expect(h.current().attempts).toBe(0);
  });
  it.each(["FAILED", "UNKNOWN", "THROW"] as const)(
    "envio %s nunca torna desafio utilizável",
    async (outcome) => {
      const h = harness();
      h.delivery.outcome = outcome;
      const { code } = await issue(h);
      expect(h.current().status).toBe("INVALIDATED");
      expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
        "NOT_COMPLETED",
      );
    },
  );
  it("não anuncia código enviado quando a reserva sofreu rollback/COMMIT incerto", async () => {
    for (const fault of [
      "ROLLBACK",
      "UNKNOWN_APPLIED",
      "UNKNOWN_ROLLED_BACK",
    ] as const) {
      const h = harness();
      h.repository.fault = fault;
      expect(await h.useCases.request(proofInvitationToken)).toEqual({
        status: "REQUEST_RECEIVED",
      });
      expect(h.delivery.messages).toHaveLength(0);
      expect(h.repository.transactionCount).toBe(1);
      expect(
        [...h.repository.state.challenges.values()].every(
          (row) => row.status === "DELIVERY_PENDING",
        ),
      ).toBe(true);
    }
  });
  it("falha ao registrar entrega deixa pendente não utilizável", async () => {
    const h = harness();
    h.delivery.beforeReturn = async () => {
      h.repository.fault = "ROLLBACK";
    };
    const { code } = await issue(h);
    expect(h.current().status).toBe("DELIVERY_PENDING");
    expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
      "NOT_COMPLETED",
    );
  });
  it.each(["UNKNOWN_APPLIED", "UNKNOWN_ROLLED_BACK"] as const)(
    "ativação com COMMIT %s mantém resposta uniforme e não repete envio",
    async (fault) => {
      const h = harness();
      h.delivery.beforeReturn = async () => {
        h.repository.fault = fault;
      };
      const { code } = await issue(h);
      expect(h.delivery.messages).toHaveLength(1);
      expect(h.repository.transactionCount).toBe(2);
      expect(h.diagnostics.record).toHaveBeenCalledExactlyOnceWith(
        "COMMIT_UNKNOWN",
      );
      expect(h.current().status).toBe(
        fault === "UNKNOWN_APPLIED" ? "READY" : "DELIVERY_PENDING",
      );
      expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
        fault === "UNKNOWN_APPLIED" ? "ACCEPTED" : "NOT_COMPLETED",
      );
    },
  );
  it("falha de negócio desfaz consumo e membership no double transacional", async () => {
    const { h, code } = await issue();
    h.repository.acceptFailure = true;
    expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
      "NOT_COMPLETED",
    );
    expect(h.current().status).toBe("READY");
    expect(h.current().attempts).toBe(0);
    expect(h.context().invitation.status).toBe("PENDING");
    expect(h.repository.state.memberships.size).toBe(0);
  });
  it.each(["UNKNOWN_APPLIED", "UNKNOWN_ROLLED_BACK"] as const)(
    "COMMIT %s tem resultado desconhecido, sem retry automático",
    async (fault) => {
      const { h, code } = await issue();
      const count = h.repository.transactionCount;
      h.repository.fault = fault;
      expect(await h.useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
        "RESULT_UNKNOWN",
      );
      expect(h.repository.transactionCount).toBe(count + 1);
      expect(h.repository.acceptanceCalls).toBe(1);
      expect(h.current().status).toBe(
        fault === "UNKNOWN_APPLIED" ? "CONSUMED" : "READY",
      );
      expect(h.repository.state.memberships.size).toBe(
        fault === "UNKNOWN_APPLIED" ? 1 : 0,
      );
    },
  );
  it("expiração durante a validação desfaz consumo", async () => {
    const { h, code } = await issue();
    let reads = 0;
    const useCases = emailProofUseCases({
      ...h.deps,
      clock: { now: () => (++reads === 1 ? proofNow : proofNow + 300_000) },
    });
    expect(await useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
      "NOT_COMPLETED",
    );
    expect(h.current().status).toBe("READY");
    expect(h.repository.state.memberships.size).toBe(0);
  });
  it("respostas de solicitação não distinguem inexistência, acesso, quota e envio", async () => {
    const h = harness();
    const responses = [await h.useCases.request("invalid")];
    h.state.identity = null;
    responses.push(await h.useCases.request(proofInvitationToken));
    h.state.identity = proofIdentity();
    h.context().issuer.status = "REMOVED";
    responses.push(await h.useCases.request(proofInvitationToken));
    h.context().issuer.status = "ACTIVE";
    responses.push(await h.useCases.request(proofInvitationToken));
    responses.push(await h.useCases.request(proofInvitationToken));
    expect(
      responses.every(
        (r) => JSON.stringify(r) === '{"status":"REQUEST_RECEIVED"}',
      ),
    ).toBe(true);
    expect(emailProofRequestMessage()).not.toContain(proofIdentity().email);
  });
  it("logs, erros, diagnósticos e DTOs não recebem código, e-mail ou exceção do adapter", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = harness();
    h.delivery.outcome = "THROW";
    const response = await h.useCases.request(proofInvitationToken);
    const code = h.delivery.messages[0]!.code;
    const output = JSON.stringify([
      response,
      h.diagnostics.record.mock.calls,
      emailProofAcceptanceMessage("NOT_COMPLETED"),
      emailProofAcceptanceMessage("RESULT_UNKNOWN"),
    ]);
    for (const marker of [
      code,
      proofInvitationToken,
      proofIdentity().email,
      "SIMULATED_SENSITIVE_TRANSPORT_DETAIL",
    ])
      expect(output.includes(marker)).toBe(false);
    expect(h.diagnostics.record.mock.calls.flat()).toEqual([
      "DELIVERY_UNKNOWN",
    ]);
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
  it("falha no diagnóstico preserva a classificação de COMMIT incerto", async () => {
    const { h, code } = await issue();
    const record = vi.fn(() => {
      throw new Error("offline");
    });
    h.repository.fault = "UNKNOWN_APPLIED";
    const useCases = emailProofUseCases({
      ...h.deps,
      diagnostics: { record },
    });
    expect(await useCases.verifyAndAccept(proofInvitationToken, code)).toBe(
      "RESULT_UNKNOWN",
    );
    expect(record).toHaveBeenCalledExactlyOnceWith("COMMIT_UNKNOWN");
    expect(h.current().status).toBe("CONSUMED");
  });
});

describe("concorrência exclusivamente simulada", () => {
  it("duas criações concorrentes debitam cooldown e enviam uma vez", async () => {
    const h = harness();
    await Promise.all([
      h.useCases.request(proofInvitationToken),
      h.useCases.request(proofInvitationToken),
    ]);
    expect(h.delivery.messages).toHaveLength(1);
  });
  it("duas aceitações concorrentes produzem um vínculo e um consumo", async () => {
    const { h, code } = await issue();
    const results = await Promise.all([
      h.useCases.verifyAndAccept(proofInvitationToken, code),
      h.useCases.verifyAndAccept(proofInvitationToken, code),
    ]);
    expect(results.sort()).toEqual(["ACCEPTED", "NOT_COMPLETED"]);
    expect(h.repository.state.memberships.size).toBe(1);
    expect(h.repository.acceptanceCalls).toBe(1);
  });
  it("retorno tardio do primeiro envio não ressuscita desafio substituído", async () => {
    const h = harness();
    const gate = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    let sends = 0;
    h.delivery.beforeReturn = async () => {
      if (++sends === 1) {
        started.resolve();
        await gate.promise;
      }
    };
    const first = h.useCases.request(proofInvitationToken);
    await started.promise;
    h.clock.value += 60_000;
    try {
      await h.useCases.request(proofInvitationToken);
    } finally {
      gate.resolve();
    }
    await first;
    const old = h.delivery.messages[0]!.code;
    const next = h.delivery.messages[1]!.code;
    expect([...h.repository.state.challenges.values()][0]!.status).toBe(
      "INVALIDATED",
    );
    expect(await h.useCases.verifyAndAccept(proofInvitationToken, old)).toBe(
      "NOT_COMPLETED",
    );
    expect(await h.useCases.verifyAndAccept(proofInvitationToken, next)).toBe(
      "ACCEPTED",
    );
  });
});
