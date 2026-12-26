import { afterEach, describe, expect, it, vi } from "vitest";
import { google } from "better-auth/social-providers";
import {
  evaluateSyntheticGoogleClaims,
  type OfflineRejection,
  type SyntheticBinding,
  type SyntheticChallenge,
  type SyntheticCurrentContext,
} from "../offline/google-invitation-step-up";

// Entirely fictitious in-memory identity; never an OAuth request or real account.
const now = Date.UTC(2026, 10, 9, 12);
const seconds = now / 1000;
const clientId = "offline-only-client.invalid";
function fixture() {
  const binding: SyntheticBinding = {
    sessionId: "offline-session",
    userId: "offline-user",
    accountId: "offline-account-row",
    googleSub: "offline-google-subject",
    organizationId: "offline-organization",
    invitationId: "offline-invitation",
    recipientEmail: "offline.fixture+tag@gmail.com",
  };
  const challenge: SyntheticChallenge = {
    binding: { ...binding },
    clientId,
    nonce: "offline-only-nonce-not-a-real-challenge",
    createdAt: now - 10_000,
    expiresAt: now + 290_000,
    status: "PENDING",
  };
  const current: SyntheticCurrentContext = {
    binding: { ...binding },
    providerId: "google",
    localEmail: binding.recipientEmail,
    localEmailVerified: true,
    sessionExpiresAt: now + 600_000,
    invitationExpiresAt: now + 600_000,
  };
  const claims: Record<string, unknown> = {
    iss: "https://accounts.google.com",
    aud: clientId,
    sub: binding.googleSub,
    nonce: challenge.nonce,
    iat: seconds,
    exp: seconds + 3600,
    auth_time: seconds - 20,
    email: binding.recipientEmail,
    email_verified: true,
  };
  return { claims, challenge, current };
}
function evaluate(f = fixture()) {
  return evaluateSyntheticGoogleClaims(f.claims, f.challenge, f.current, now);
}
function denied(code: OfflineRejection) {
  return { simulation: "REJECTED", code };
}

describe("Etapa A: política de claims exclusivamente sintéticos", () => {
  it("aceita somente como simulação, sem produzir autorização ou identidade verificada", () => {
    expect(evaluate()).toEqual({
      simulation: "CLAIMS_ACCEPTABLE",
      expiresAt: now + 280_000,
    });
  });
  it.each([null, undefined, [], "not-a-JWT", 12])(
    "nega payload inválido %#",
    (claims) => {
      const f = fixture();
      expect(
        evaluateSyntheticGoogleClaims(claims, f.challenge, f.current, now),
      ).toEqual(denied("INPUT_INVALID"));
    },
  );
  it.each([
    "sessionId",
    "userId",
    "accountId",
    "googleSub",
    "organizationId",
    "invitationId",
    "recipientEmail",
  ] as const)("rejeita mudança de vínculo %s", (key) => {
    const f = fixture();
    f.current.binding[key] = "another-offline-value";
    expect(evaluate(f)).toEqual(denied("BINDING_INVALID"));
  });
  it.each(["CONSUMED", "INVALIDATED"] as const)(
    "nega estado %s; não simula consumo atômico",
    (status) => {
      const f = fixture();
      f.challenge.status = status;
      expect(evaluate(f)).toEqual(denied("CHALLENGE_UNAVAILABLE"));
    },
  );
  it.each(["sessionExpiresAt", "invitationExpiresAt"] as const)(
    "nega expiração exata de %s",
    (key) => {
      const f = fixture();
      f.current[key] = now;
      expect(evaluate(f)).toEqual(
        denied(
          key === "sessionExpiresAt"
            ? "SESSION_UNAVAILABLE"
            : "INVITATION_UNAVAILABLE",
        ),
      );
    },
  );
  it("não usa emailVerified local como evidência Google", () => {
    const f = fixture();
    delete f.claims.email_verified;
    expect(evaluate(f)).toEqual(denied("EMAIL_INVALID"));
    f.claims.email_verified = true;
    f.current.localEmailVerified = false;
    expect(evaluate(f)).toEqual(denied("BINDING_INVALID"));
  });
  it.each([undefined, null, "", "123", false, NaN, Infinity, -1, 1.5])(
    "rejeita auth_time ausente/inválido %# sem coagir tipos",
    (value) => {
      const f = fixture();
      f.claims.auth_time = value;
      expect(evaluate(f)).toEqual(denied("AUTH_TIME_INVALID"));
    },
  );
  it.each([seconds - 300, seconds - 301, seconds + 31])(
    "rejeita auth_time fora da janela %#; iat novo não substitui autenticação",
    (value) => {
      const f = fixture();
      f.claims.auth_time = value;
      expect(evaluate(f)).toEqual(denied("AUTH_TIME_INVALID"));
    },
  );
  it("aceita 299 segundos e reduz a prova ao segundo restante", () => {
    const f = fixture();
    f.claims.auth_time = seconds - 299;
    expect(evaluate(f)).toEqual({
      simulation: "CLAIMS_ACCEPTABLE",
      expiresAt: now + 1000,
    });
  });
  it("tolera somente 30s de relógio futuro sem aumentar o TTL do desafio", () => {
    const f = fixture();
    f.claims.iat = seconds + 30;
    f.claims.auth_time = seconds + 30;
    expect(evaluate(f)).toEqual({
      simulation: "CLAIMS_ACCEPTABLE",
      expiresAt: f.challenge.expiresAt,
    });
  });
  it("rejeita auth_time incompatível com iat", () => {
    const f = fixture();
    f.challenge.createdAt = now - 40_000;
    f.challenge.expiresAt = now + 260_000;
    f.claims.iat = seconds - 40;
    f.claims.auth_time = seconds;
    expect(evaluate(f)).toEqual(denied("AUTH_TIME_INVALID"));
  });
  it.each([
    { exp: seconds },
    { exp: "9999999999" },
    { iat: seconds + 31 },
    { iat: seconds - 41 },
    { iat: null },
    { nbf: seconds + 1 },
    { nbf: "invalid" },
  ])("rejeita tempos do ID token inválidos %#", (change) => {
    const f = fixture();
    Object.assign(f.claims, change);
    expect(evaluate(f)).toEqual(denied("TOKEN_TIME_INVALID"));
  });
  it.each([
    { iss: "https://issuer.invalid", code: "ISSUER_INVALID" },
    { aud: "other-client.invalid", code: "AUDIENCE_INVALID" },
    { aud: [], code: "AUDIENCE_INVALID" },
    { aud: [clientId, null], code: "AUDIENCE_INVALID" },
    { aud: [clientId, clientId], code: "AUDIENCE_INVALID" },
    { azp: "other-client.invalid", code: "AUDIENCE_INVALID" },
    { nonce: undefined, code: "NONCE_INVALID" },
    { nonce: "other-offline-nonce", code: "NONCE_INVALID" },
    { sub: "another-offline-subject", code: "SUBJECT_INVALID" },
    { sub: null, code: "SUBJECT_INVALID" },
  ] as const)("rejeita issuer/audience/nonce/sub %#", ({ code, ...change }) => {
    const f = fixture();
    Object.assign(f.claims, change);
    expect(evaluate(f)).toEqual(denied(code));
  });
  it("exige azp no token de audiência múltipla", () => {
    const f = fixture();
    f.claims.aud = [clientId, "another-client.invalid"];
    expect(evaluate(f)).toEqual(denied("AUDIENCE_INVALID"));
    f.claims.azp = clientId;
    f.claims.iss = "accounts.google.com";
    expect(evaluate(f).simulation).toBe("CLAIMS_ACCEPTABLE");
  });
  it.each([
    { email: "other.fixture@gmail.com" },
    { email_verified: false },
    { email_verified: "true" },
    { email: "\u212Aate@gmail.com" },
    { email: "offline.fixture@gmail.com" },
    { email: "offlinefixture+tag@gmail.com" },
  ])("rejeita e-mail divergente/inválido e aliases presumidos %#", (change) => {
    const f = fixture();
    Object.assign(f.claims, change);
    expect(evaluate(f)).toEqual(denied("EMAIL_INVALID"));
  });
  it("mantém trim/ASCII/lowercase, sem remover pontos nem +", () => {
    const f = fixture();
    f.claims.email = "  OFFLINE.FIXTURE+TAG@GMAIL.COM  ";
    expect(evaluate(f).simulation).toBe("CLAIMS_ACCEPTABLE");
  });
  it("não sincroniza e-mail local antigo silenciosamente", () => {
    const f = fixture();
    f.current.localEmail = "old-offline-address@gmail.com";
    expect(evaluate(f)).toEqual(denied("EMAIL_INVALID"));
  });
  it("Workspace requer hd válido; domínio do endereço não comprova autoridade", () => {
    const f = fixture();
    f.claims.email = "synthetic@workspace.example.invalid";
    f.challenge.binding.recipientEmail = f.claims.email as string;
    f.current.binding.recipientEmail = f.claims.email as string;
    f.current.localEmail = f.claims.email as string;
    expect(evaluate(f)).toEqual(denied("EMAIL_AUTHORITY_INVALID"));
    // Workspace aliases need not match hd. This is still synthetic, not attested.
    f.claims.hd = "primary.example.invalid";
    expect(evaluate(f).simulation).toBe("CLAIMS_ACCEPTABLE");
    for (const invalid of [null, "", "example.invalid/evil", "\u212A.invalid"])
      expect(evaluate({ ...f, claims: { ...f.claims, hd: invalid } })).toEqual(
        denied("EMAIL_AUTHORITY_INVALID"),
      );
  });
  it.each(["sessionExpiresAt", "invitationExpiresAt"] as const)(
    "limita a prova à expiração de %s",
    (key) => {
      const f = fixture();
      f.current[key] = now + 5000;
      expect(evaluate(f)).toEqual({
        simulation: "CLAIMS_ACCEPTABLE",
        expiresAt: now + 5000,
      });
    },
  );
  it("rejeita desafio vencido, futuro ou maior que cinco minutos", () => {
    for (const change of [
      { expiresAt: now },
      { expiresAt: now + 600_000 },
      { createdAt: now + 31_000 },
    ]) {
      const f = fixture();
      Object.assign(f.challenge, change);
      expect(evaluate(f)).toEqual(denied("CHALLENGE_UNAVAILABLE"));
    }
  });
  it("retorna somente códigos fixos; nenhuma claim rejeitada é serializada", () => {
    const f = fixture();
    f.claims.email = "synthetic-marker-do-not-echo@example.invalid";
    expect(evaluate(f)).toEqual(denied("EMAIL_INVALID"));
    expect(JSON.stringify(evaluate(f))).not.toContain("synthetic-marker");
  });
});

describe("API Google instalada do Better Auth, sem transporte", () => {
  afterEach(() => vi.unstubAllGlobals());
  function providerFixture() {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("OFFLINE_NETWORK_FORBIDDEN");
      }),
    );
    return google({
      clientId,
      clientSecret: "offline-fictitious-secret-not-used-for-exchange",
      accessType: "online",
    });
  }
  it("gera URL com PKCE S256 e claims essenciais, mas não encaminha idTokenNonce", async () => {
    const provider = providerFixture();
    const url = await provider.createAuthorizationURL({
      state: "offline-only-state",
      codeVerifier: "offline-only-verifier-".repeat(3),
      redirectURI: "https://routepay.example.invalid/step-up/callback",
      idTokenNonce: "offline-only-expected-nonce",
      additionalParams: {
        claims: JSON.stringify({
          id_token: { auth_time: { essential: true } },
        }),
      },
    });
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toMatch(/^[\w-]{43}$/);
    expect(JSON.parse(url.searchParams.get("claims")!)).toEqual({
      id_token: { auth_time: { essential: true } },
    });
    expect(url.searchParams.has("nonce")).toBe(false);
    expect("requiresIdTokenNonce" in provider).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("getUserInfo decodifica um perfil sintético sem consultar Google nem comprovar assinatura", async () => {
    const provider = providerFixture();
    const claims = fixture().claims;
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    // Deliberately unsigned, fake token; this API is NOT our proof verifier.
    const fake = `${encode({ alg: "none" })}.${encode(claims)}.`;
    const info = await provider.getUserInfo({ idToken: fake });
    expect(info?.data.sub).toBe(claims.sub);
    expect(info?.user.emailVerified).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });
});
