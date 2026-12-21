import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getSchema } from "better-auth/db";
import { Pool } from "pg";
import { buildAuthOptions } from "@/server/auth/options";
import { readAuthEnvironment } from "@/server/auth/environment";
import {
  authEnvironmentFixture,
  googleAuthEnvironmentFixture,
} from "../fixtures/auth";

const read = (path: string) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const raw = read("db/migrations/0003_organization_members.sql");
const sql = raw.replace(/--[^\n]*/g, "");
function body(name: string) {
  const start = sql.indexOf(`CREATE FUNCTION public.${name}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = sql.indexOf("$body$;", start);
  return sql.slice(start, end);
}

describe("0003: contrato estático apenas, NÃO valida PostgreSQL real", () => {
  it.each([
    [
      "0001_better_auth.sql",
      "9fc3fc47f41c6bd5f864539fee7426ba7380a00cc17abef2b3e7920979424ec1",
    ],
    [
      "0002_organizations.sql",
      "d2d720527711c52ec5ed23fbaba6876e6bf6cd822b8ee244c507f89f9bf253b0",
    ],
  ])("preserva migration imutável %s", (file, hash) => {
    expect(
      createHash("sha256")
        .update(read(`db/migrations/${file}`))
        .digest("hex"),
    ).toBe(hash);
    expect(sql).not.toMatch(/\bDROP\s|CREATE OR REPLACE/i);
    expect(sql.match(/^ALTER[^;]+;/gm)).toEqual([
      "ALTER TABLE public.organization_invitations ENABLE ROW LEVEL SECURITY;",
    ]);
  });
  it("prepara uma tabela, somente hash, estados e unicidades explícitos", () => {
    expect(sql.match(/CREATE TABLE public\./g)).toHaveLength(1);
    expect(sql).toContain("token_hash text NOT NULL UNIQUE");
    expect(sql).not.toMatch(/\btoken\s+text|\btoken_plaintext\b|\braw_token\b/);
    expect(sql).toContain(
      "status IN ('PENDING', 'ACCEPTED', 'REVOKED', 'EXPIRED')",
    );
    expect(sql).toContain("WHERE status = 'PENDING'");
    expect(sql).toContain("ON UPDATE RESTRICT ON DELETE RESTRICT");
    expect(sql).toContain(
      "accepted_membership_id uuid UNIQUE REFERENCES public.organization_memberships(id)",
    );
    expect(sql).toContain("expires_at = created_at + interval '72 hours'");
    expect(sql).toContain("accepted_at < expires_at");
    expect(sql).toContain(
      "accepted_by_user_id IS NULL AND accepted_membership_id IS NULL",
    );
  });
  it("preserva tokens/identidades e limita autoridade corrente do emissor", () => {
    const actor = body("routepay_member_actor");
    expect(actor).toContain("public.routepay_current_actor()");
    expect(actor).toContain("u.email_verified");
    expect(actor).toContain("a.provider_id = 'google'");
    expect(actor).toContain('lower(u.email COLLATE "C") = actor_email');
    const check = body("routepay_check_invitation");
    for (const clause of [
      "i.status = 'PENDING'",
      "i.recipient_email = actor_email",
      "o.status = 'ACTIVE'",
      "creator.status = 'ACTIVE'",
      "creator.role = 'OWNER'",
      "creator.role = 'ADMIN' AND i.role = 'OPERATOR'",
      "i.expires_at > pg_catalog.clock_timestamp()",
      "existing.user_id = actor_uuid",
    ])
      expect(check).toContain(clause);
    const creation = body("routepay_create_invitation");
    expect(creation).toContain(
      "actor_role = 'ADMIN' AND intended_role = 'OPERATOR'",
    );
    expect(creation).not.toMatch(/FROM public\.auth_(?:users|accounts)/);
    expect(sql).not.toMatch(
      /SELECT[^;]+(?:access_token|refresh_token|id_token|password)/is,
    );
  });
  it("adquire organização antes do convite e revalida antes de inserir vínculo", () => {
    for (const name of [
      "routepay_create_invitation",
      "routepay_revoke_invitation",
      "routepay_accept_invitation",
    ]) {
      const operation = body(name);
      const parent = operation.indexOf(
        "FROM public.organizations AS o WHERE o.id = org_id FOR UPDATE",
      );
      expect(parent).toBeGreaterThanOrEqual(0);
      const write = operation.search(/(?:INSERT INTO|UPDATE public\.)/);
      expect(parent).toBeLessThan(write);
    }
    const accept = body("routepay_accept_invitation");
    expect(accept.indexOf("FROM public.organizations AS o")).toBeLessThan(
      accept.indexOf("AND i.organization_id = org_id FOR UPDATE"),
    );
    expect(
      accept.indexOf("AND i.organization_id = org_id FOR UPDATE"),
    ).toBeLessThan(accept.indexOf("public.routepay_check_invitation("));
    expect(accept.indexOf("public.routepay_check_invitation(")).toBeLessThan(
      accept.indexOf("INSERT INTO public.organization_memberships"),
    );
    expect(sql).not.toMatch(
      /UPDATE public\.organization_memberships|DELETE FROM public\.organization_memberships/,
    );
    expect(body("routepay_guard_invitation")).toContain(
      "OLD.status <> 'PENDING'",
    );
    expect(body("routepay_guard_invitation")).toContain(
      "m.organization_id = NEW.organization_id",
    );
  });
  it("nega acesso direto com RLS e concede somente seis funções específicas", () => {
    expect(sql).toContain(
      "ALTER TABLE public.organization_invitations ENABLE ROW LEVEL SECURITY",
    );
    expect(sql).toContain(
      "AS RESTRICTIVE FOR ALL TO routepay_app USING (false) WITH CHECK (false)",
    );
    const grants = [...sql.matchAll(/^GRANT[\s\S]+?;/gm)].map(
      ([value]) => value,
    );
    expect(grants).toHaveLength(1);
    expect(grants[0]).toContain("GRANT EXECUTE ON FUNCTION");
    expect(grants[0]?.match(/public\.routepay_/g)).toHaveLength(6);
    expect(grants[0]).not.toMatch(
      /routepay_(?:member_actor|member_role|guard_invitation|check_invitation|invitation_email_valid)\(/,
    );
    expect(sql).toMatch(
      /REVOKE ALL PRIVILEGES ON FUNCTION[\s\S]+FROM PUBLIC, routepay_app;/,
    );
    const functions = [
      ...sql.matchAll(/CREATE FUNCTION public\.[\s\S]+?\$body\$;/g),
    ].map(([value]) => value);
    expect(functions).toHaveLength(11);
    for (const definition of functions)
      expect(definition).toContain("SET search_path = pg_catalog, pg_temp");
    expect(sql).not.toMatch(
      /\bGRANT ALL|\bEXECUTE\s+(?:format|invitation_hash)|\bALTER ROLE|\bCOMMIT\b/,
    );
  });
});

describe("contrato de confiança Google instalado (sem login ou rede)", () => {
  it("emailVerified não é entrada editável e o callback deriva a verificação do Google", () => {
    const fixture = googleAuthEnvironmentFixture();
    const options = buildAuthOptions(readAuthEnvironment(fixture), new Pool()); // No sockets.
    expect(getSchema(options).auth_users?.fields.email_verified?.input).toBe(
      false,
    );
    expect(options.account.accountLinking.enabled).toBe(false);
    expect(options.emailAndPassword.enabled).toBe(false);
    expect(Object.keys(options.socialProviders)).toEqual(["google"]);
    expect(options.socialProviders.google).toMatchObject({
      clientId: fixture.GOOGLE_CLIENT_ID,
      clientSecret: fixture.GOOGLE_CLIENT_SECRET,
      accessType: "online",
      scope: ["openid", "email", "profile"],
    });
    const google = read(
      "node_modules/@better-auth/core/dist/social-providers/google.mjs",
    );
    expect(google).toContain("emailVerified: user.email_verified");
    const update = read(
      "node_modules/better-auth/dist/api/routes/update-user.mjs",
    );
    expect(update).toContain("if (body.email) throw");
    expect(update).toContain("!ctx.context.options.user?.changeEmail?.enabled");
  });
  it("mantém cenário separado sem configuração de providers", () => {
    const options = buildAuthOptions(
      readAuthEnvironment(authEnvironmentFixture()),
      new Pool(),
    );
    expect(options.socialProviders).toEqual({});
    expect(Object.keys(options.socialProviders)).toHaveLength(0);
  });
  it("não usa logs/storage/GET automático e mantém link fora da URL enviada ao servidor", () => {
    const files = [
      "src/modules/organizations/presentation/member-actions.ts",
      "src/modules/organizations/presentation/accept-invitation.tsx",
      "src/modules/organizations/presentation/invitation-admin.tsx",
      "src/modules/organizations/infrastructure/invitation-tokens.ts",
    ];
    for (const file of files)
      expect(read(file)).not.toMatch(
        /console\.|localStorage|sessionStorage|document\.cookie|fetch\(|sendBeacon\(/,
      );
    expect(read(files[2]!)).toContain("/invitations/accept#token=");
    const page = read("src/app/(auth)/invitations/accept/page.tsx");
    expect(page).toContain('referrer: "no-referrer"');
    expect(page).not.toMatch(/(?:preview|accept)Invitation\(/);
    const tokens = read(files[3]!);
    expect(tokens).toContain("randomBytes(32)");
    expect(tokens).toContain('createHash("sha256")');
  });
});
