import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { applyLocalMigrations, readMigrations } from "@/server/db/migrations";
import { parseMigrationDatabaseTarget } from "@/server/db/target-policy";
import { migrationEnvironmentFixture } from "../fixtures/auth";

const directory = new URL("../../db/migrations/", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, directory), "utf8");
const sql = read("0004_block_invitation_acceptance.sql").replace(
  /--[^\n]*/g,
  "",
);

describe("0004: bloqueio SQL estático, sem executar migrations ou conectar PostgreSQL", () => {
  it.each([
    [
      "0001_better_auth.sql",
      "9fc3fc47f41c6bd5f864539fee7426ba7380a00cc17abef2b3e7920979424ec1",
    ],
    [
      "0002_organizations.sql",
      "d2d720527711c52ec5ed23fbaba6876e6bf6cd822b8ee244c507f89f9bf253b0",
    ],
    [
      "0003_organization_members.sql",
      "4d70a5964df1515c14296846bf37b50fd5fd09472376c73c09c5094a8569cfe1",
    ],
  ])("preserva os bytes de %s", (name, checksum) => {
    expect(createHash("sha256").update(read(name)).digest("hex")).toBe(
      checksum,
    );
  });
  it("preserva assinatura/OID e substitui o corpo inteiro por recusa incondicional", () => {
    expect(sql).toContain(
      "CREATE OR REPLACE FUNCTION public.routepay_accept_invitation(invitation_hash text, actor_email text)",
    );
    expect(sql).toContain(
      "RETURNS uuid LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp",
    );
    // Whole-body assertion: no hidden condition, delegate, SQL write or owner bypass.
    expect(
      sql
        .split("AS $body$")[1]
        ?.split("$body$;")[0]
        ?.replace(/\s+/g, " ")
        .trim(),
    ).toBe(
      "BEGIN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Aceite de convites bloqueado.'; END;",
    );
    expect(sql).not.toMatch(
      /\b(?:DROP|GRANT|INSERT|UPDATE|DELETE|TRUNCATE)\s+(?:FUNCTION|INTO|ON|public\.)/i,
    );
  });
  it("revoga PUBLIC, app, demais grantees e grant chains sem conceder permissões", () => {
    expect(sql).toMatch(
      /REVOKE ALL PRIVILEGES ON FUNCTION public\.routepay_accept_invitation\(text, text\)\s+FROM PUBLIC, routepay_app CASCADE/,
    );
    expect(sql).toContain(
      "pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner)))",
    );
    expect(sql).toContain("FROM %I CASCADE");
    expect(sql).toContain("a.grantee <> acceptance_owner");
    expect(sql).not.toMatch(/\bGRANT\b|\bALTER\s+ROLE\b/);
  });
  it("verifica grants efetivos, PUBLIC, SET ROLE, DDL e privilégios por coluna", () => {
    for (const clause of [
      "pg_catalog.has_function_privilege(r.oid, acceptance_oid, 'EXECUTE')",
      "pg_catalog.pg_has_role(r.oid, acceptance_owner, 'MEMBER')",
      "a.grantee = 0 AND a.privilege_type = 'EXECUTE'",
      "pg_catalog.pg_has_role(application_oid, r.oid, 'MEMBER')",
      "pg_catalog.has_schema_privilege(r.oid, 'public', 'CREATE')",
      "pg_catalog.has_database_privilege(r.oid, pg_catalog.current_database(), 'CREATE, TEMPORARY')",
      "pg_catalog.has_any_column_privilege(r.oid, 'public.organization_memberships'",
      "pg_catalog.has_any_column_privilege(r.oid, 'public.organization_invitations'",
      "Assinaturas de aceite inesperadas.",
    ])
      expect(sql).toContain(clause);
  });
  it("rejeita novas entradas definer acessíveis e preserva criação da primeira organização", () => {
    expect(sql).toContain(
      "WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')",
    );
    expect(sql).toContain(
      "'public.routepay_create_organization(text)'::pg_catalog.regprocedure::oid",
    );
    expect(sql).toContain(
      "pg_catalog.has_schema_privilege(r.oid, n.oid, 'USAGE')",
    );
    expect(sql).toContain(
      "pg_catalog.has_function_privilege(r.oid, p.oid, 'EXECUTE')",
    );
    expect(sql).not.toMatch(/\bCREATE TABLE\b|\bALTER TABLE\b|\bCOMMIT\b/);
  });
  it("o runner instala apenas 0004 após o histórico 0001–0003, na mesma transação", async () => {
    const migrations = await readMigrations(directory.pathname);
    const lockdown = migrations.at(-1)!;
    expect(lockdown.name).toBe("0004_block_invitation_acceptance.sql");
    const query = vi.fn(async (statement: string) => {
      if (statement.startsWith("SELECT current_database"))
        return {
          rows: [
            {
              database: "routepay_dev",
              role: "routepay_migrator",
              login_role: "routepay_migrator",
              owner: "routepay_migrator",
              address: "127.0.0.1",
              port: 5432,
              version: 180006,
            },
          ],
        };
      if (statement.startsWith("SELECT name, checksum"))
        return {
          rows: migrations
            .slice(0, 3)
            .map(({ name, checksum }) => ({ name, checksum })),
        };
      return { rows: [] };
    });
    const target = parseMigrationDatabaseTarget(
      migrationEnvironmentFixture().MIGRATION_DATABASE_URL,
    );
    await expect(
      applyLocalMigrations({ query }, target, "routepay_dev", migrations),
    ).resolves.toEqual([lockdown.name]);
    expect(query).toHaveBeenCalledWith(lockdown.sql);
    for (const previous of migrations.slice(0, 3))
      expect(query).not.toHaveBeenCalledWith(previous.sql);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("INSERT INTO public.routepay_schema_migrations"),
      [lockdown.name, lockdown.checksum],
    );
    expect(query).toHaveBeenLastCalledWith("COMMIT");
  });
});
