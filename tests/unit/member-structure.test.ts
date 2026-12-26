import { describe, expect, it, vi } from "vitest";
import {
  invitationConstraintsQuery,
  StructureValidationError,
  structureFailureCodes,
  verifyInvitationConstraints,
  verifyMemberStructure,
} from "../integration/member-structure";
import {
  migrationChecksums,
  memberLimits,
  safeFailureCode,
  validateMemberReport,
  type MemberReport,
} from "../integration/member-contract";
import { integrationTarget } from "../integration/postgres-target";

type Row = Record<string, unknown>;
function constraint(
  contype: string,
  conname: string,
  columns: string[] = [],
  extra: Row = {},
): Row {
  return {
    contype,
    conname,
    column_names: columns,
    convalidated: true,
    conenforced: true,
    confupdtype: " ",
    confdeltype: " ",
    ...extra,
  };
}
/** Fabricated catalog metadata. No SQL, pg.Client or connection is executed. */
function pg18Constraints(): Row[] {
  return [
    ...[
      "email",
      "role",
      "hash",
      "status",
      "lifetime",
      "acceptance",
      "revocation",
    ].map((name) => constraint("c", `organization_invitations_${name}`)),
    ...[
      ["organization_id", "organizations"],
      ["created_by_user_id", "auth_users"],
      ["accepted_by_user_id", "auth_users"],
      ["accepted_membership_id", "organization_memberships"],
      ["revoked_by_user_id", "auth_users"],
    ].map(([column, table]) =>
      constraint("f", `fixture_${column}_fk`, [column!], {
        confupdtype: "r",
        confdeltype: "r",
        foreign_schema: "public",
        foreign_table: table,
        foreign_column_names: ["id"],
      }),
    ),
    ...[
      "id",
      "organization_id",
      "recipient_email",
      "role",
      "token_hash",
      "status",
      "created_by_user_id",
      "created_at",
      "expires_at",
    ].map((column) => constraint("n", `fixture_${column}_nn`, [column])),
    constraint("p", "fixture_pk", ["id"]),
    constraint("u", "fixture_hash_unique", ["token_hash"]),
    constraint("u", "fixture_membership_unique", ["accepted_membership_id"]),
  ];
}
function expectCode(work: () => unknown, code: string) {
  let failure: unknown;
  try {
    work();
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(StructureValidationError);
  expect(safeFailureCode(failure)).toBe(code);
}
const countCodes = [
  ["c", "STRUCTURE_CHECK_COUNT"],
  ["f", "STRUCTURE_FK_COUNT"],
  ["n", "STRUCTURE_NOT_NULL_COUNT"],
  ["p", "STRUCTURE_PK_COUNT"],
  ["u", "STRUCTURE_UNIQUE_COUNT"],
] as const;

describe("constraints PostgreSQL 18: validação pura de metadados simulados", () => {
  it("aceita 7 CHECK, 5 FK, 9 NOT NULL, 1 PK e 2 UNIQUE independentemente da ordem", () => {
    const rows = pg18Constraints();
    expect(rows).toHaveLength(24);
    expect(() => verifyInvitationConstraints(rows)).not.toThrow();
    expect(() => verifyInvitationConstraints(rows.reverse())).not.toThrow();
  });
  it("rejeita o contrato antigo de 15 constraints sem NOT NULL", () => {
    const rows = pg18Constraints().filter((row) => row.contype !== "n");
    expect(rows).toHaveLength(15);
    expectCode(
      () => verifyInvitationConstraints(rows),
      "STRUCTURE_NOT_NULL_COUNT",
    );
  });
  it("total 24 não mascara composição incorreta", () => {
    const rows = pg18Constraints();
    rows.find((row) => row.contype === "n")!.contype = "u";
    expect(rows).toHaveLength(24);
    expectCode(
      () => verifyInvitationConstraints(rows),
      "STRUCTURE_NOT_NULL_COUNT",
    );
  });
  it.each(countCodes)("rejeita ausência de constraint %s", (type, code) => {
    const rows = pg18Constraints();
    rows.splice(
      rows.findIndex((row) => row.contype === type),
      1,
    );
    expectCode(() => verifyInvitationConstraints(rows), code);
  });
  it.each(countCodes)("rejeita constraint %s excedente", (type, code) => {
    const rows = pg18Constraints();
    rows.push({
      ...rows.find((row) => row.contype === type)!,
      conname: "fixture_extra",
    });
    expectCode(() => verifyInvitationConstraints(rows), code);
  });
  it.each(["c", "f", "n", "p", "u"])(
    "exige validação e enforcement também para tipo %s",
    (type) => {
      for (const [field, code] of [
        ["convalidated", "STRUCTURE_CONSTRAINT_VALIDATED"],
        ["conenforced", "STRUCTURE_CONSTRAINT_ENFORCED"],
      ]) {
        const rows = pg18Constraints();
        rows.find((row) => row.contype === type)![field!] = false;
        expectCode(() => verifyInvitationConstraints(rows), code!);
      }
    },
  );
  it.each([null, undefined, 1, "true"])(
    "não aceita flags inválidas em runtime, caso %#",
    (flag) => {
      for (const [field, code] of [
        ["convalidated", "STRUCTURE_CONSTRAINT_VALIDATED"],
        ["conenforced", "STRUCTURE_CONSTRAINT_ENFORCED"],
      ]) {
        const rows = pg18Constraints();
        rows[0]![field!] = flag;
        expectCode(() => verifyInvitationConstraints(rows), code!);
      }
    },
  );
  it.each([0, 1, 2, 3, 4])(
    "exige RESTRICT em UPDATE e DELETE da FK %i",
    (index) => {
      for (const field of ["confupdtype", "confdeltype"]) {
        const rows = pg18Constraints();
        rows.filter((row) => row.contype === "f")[index]![field] = "a";
        expectCode(
          () => verifyInvitationConstraints(rows),
          "STRUCTURE_FK_RESTRICT",
        );
      }
    },
  );
  it.each(["t", "x", "toString", null])(
    "rejeita tipos inesperados, caso %#",
    (type) => {
      const rows = pg18Constraints();
      rows[0]!.contype = type;
      expectCode(
        () => verifyInvitationConstraints(rows),
        "STRUCTURE_CONSTRAINT_TYPE",
      );
    },
  );
  it("valida os sete CHECKs nomeados, sem aceitar substituição mantendo a contagem", () => {
    const rows = pg18Constraints();
    rows[0]!.conname = "fixture_unexpected_check";
    expectCode(
      () => verifyInvitationConstraints(rows),
      "STRUCTURE_CHECK_NAMES",
    );
  });
  it("valida as nove colunas NOT NULL, incluindo id e excluindo campos opcionais", () => {
    const rows = pg18Constraints();
    rows.find(
      (row) =>
        row.contype === "n" && String(row.conname).includes("created_at"),
    )!.column_names = ["accepted_at"];
    expectCode(
      () => verifyInvitationConstraints(rows),
      "STRUCTURE_NOT_NULL_COLUMNS",
    );
  });
  it("valida a PK de id e as duas unicidades específicas", () => {
    const pk = pg18Constraints();
    pk.find((row) => row.contype === "p")!.column_names = ["token_hash"];
    expectCode(() => verifyInvitationConstraints(pk), "STRUCTURE_PK_COLUMNS");
    const unique = pg18Constraints();
    unique.filter((row) => row.contype === "u")[1]!.column_names = [
      "token_hash",
    ];
    expectCode(
      () => verifyInvitationConstraints(unique),
      "STRUCTURE_UNIQUE_COLUMNS",
    );
  });
  it.each([
    { foreign_schema: "other_schema" },
    { foreign_table: "auth_sessions" },
    { foreign_column_names: ["email"] },
    { column_names: ["recipient_email"] },
  ])("valida colunas e destino da FK, caso %#", (change) => {
    const rows = pg18Constraints();
    Object.assign(
      rows.find((row) => row.contype === "f")!,
      change,
    );
    expectCode(() => verifyInvitationConstraints(rows), "STRUCTURE_FK_TARGETS");
  });
  it.each(
    [null, undefined, {}, [null], [{}], [[]]].map((value) => ({ value })),
  )("rejeita metadados incompatíveis sem TypeError, caso %#", ({ value }) => {
    expectCode(
      () => verifyInvitationConstraints(value),
      "STRUCTURE_CONSTRAINT_METADATA",
    );
  });
  it("rejeita duplicações de metadados sem confundir com composição válida", () => {
    const rows = pg18Constraints();
    rows[1]!.conname = rows[0]!.conname;
    expectCode(
      () => verifyInvitationConstraints(rows),
      "STRUCTURE_CONSTRAINT_METADATA",
    );
  });
});

type Catalog = Record<
  "tables" | "policy" | "constraints" | "indexes" | "functions" | "acl",
  Row[]
>;
function catalogFixture() {
  const allowed = [
    "routepay_list_members",
    "routepay_create_invitation",
    "routepay_list_invitations",
    "routepay_revoke_invitation",
    "routepay_preview_invitation",
    "routepay_accept_invitation",
  ];
  const data: Catalog = {
    tables: [
      "auth_users",
      "auth_accounts",
      "auth_sessions",
      "auth_verifications",
      "routepay_schema_migrations",
      "organizations",
      "organization_memberships",
      "organization_invitations",
    ].map((relname) => ({
      relname,
      owner: "routepay_migrator",
      relrowsecurity: [
        "organizations",
        "organization_memberships",
        "organization_invitations",
      ].includes(relname),
    })),
    policy: [
      {
        polpermissive: false,
        polcmd: "*",
        read: "false",
        write: "false",
        role: true,
      },
    ],
    constraints: pg18Constraints(),
    indexes: Array.from({ length: 8 }, () => ({
      indisvalid: true,
      indisready: true,
      owner: "routepay_migrator",
    })),
    functions: [
      ...allowed,
      "routepay_invitation_email_valid",
      "routepay_guard_invitation",
      "routepay_member_actor",
      "routepay_member_role",
      "routepay_check_invitation",
    ].map((proname) => ({
      proname,
      prosecdef:
        allowed.includes(proname) || proname === "routepay_guard_invitation",
      proconfig: ["search_path=pg_catalog, pg_temp"],
      owner: "routepay_migrator",
      app: allowed.includes(proname),
      public: false,
    })),
    acl: [
      {
        table_access: false,
        history_access: false,
        inherited: false,
        ddl: false,
      },
    ],
  };
  const reader = {
    query: vi.fn(async (sql: string) => {
      if (sql === invitationConstraintsQuery) return { rows: data.constraints };
      if (sql.includes("c.relkind='r'")) return { rows: data.tables };
      if (sql.includes("FROM pg_policy")) return { rows: data.policy };
      if (sql.includes("FROM pg_index")) return { rows: data.indexes };
      if (sql.includes("FROM pg_proc")) return { rows: data.functions };
      if (sql.includes("has_table_privilege")) return { rows: data.acl };
      throw new Error("Unexpected catalog query in offline fixture");
    }),
  };
  return { data, reader };
}
describe("fase structure: leitor de catálogo simulado e erros sanitizados", () => {
  it("o caminho estrutural usa conenforced, colunas e FKs e publica 24 após validação", async () => {
    const { reader } = catalogFixture();
    await expect(verifyMemberStructure(reader)).resolves.toMatchObject({
      constraints: 24,
      rlsTables: 3,
      objects: 8,
    });
    expect(reader.query).toHaveBeenCalledWith(invitationConstraintsQuery);
    expect(invitationConstraintsQuery).toContain("c.conenforced");
    expect(invitationConstraintsQuery).toContain("pg_catalog.pg_attribute");
    expect(reader.query.mock.calls.every(([sql]) => /^SELECT /.test(sql))).toBe(
      true,
    );
  });
  const cases: { code: string; mutate(data: Catalog): void }[] = [
    {
      code: "STRUCTURE_TABLE_COUNT",
      mutate: (d) => {
        d.tables.pop();
      },
    },
    {
      code: "STRUCTURE_TABLE_NAMES",
      mutate: (d) => {
        d.tables[0]!.relname = "unexpected";
      },
    },
    {
      code: "STRUCTURE_TABLE_OWNER",
      mutate: (d) => {
        d.tables[0]!.owner = "other";
      },
    },
    {
      code: "STRUCTURE_RLS",
      mutate: (d) => {
        d.tables[7]!.relrowsecurity = false;
      },
    },
    {
      code: "STRUCTURE_POLICY_COUNT",
      mutate: (d) => {
        d.policy = [];
      },
    },
    {
      code: "STRUCTURE_POLICY_DEFINITION",
      mutate: (d) => {
        d.policy[0]!.write = "true";
      },
    },
    {
      code: "STRUCTURE_CONSTRAINT_ENFORCED",
      mutate: (d) => {
        d.constraints[0]!.conenforced = false;
      },
    },
    {
      code: "STRUCTURE_INDEX_COUNT",
      mutate: (d) => {
        d.indexes.pop();
      },
    },
    {
      code: "STRUCTURE_INDEX_VALID",
      mutate: (d) => {
        d.indexes[0]!.indisready = false;
      },
    },
    {
      code: "STRUCTURE_INDEX_OWNER",
      mutate: (d) => {
        d.indexes[0]!.owner = "other";
      },
    },
    {
      code: "STRUCTURE_FUNCTION_COUNT",
      mutate: (d) => {
        d.functions.pop();
      },
    },
    {
      code: "STRUCTURE_FUNCTION_NAMES",
      mutate: (d) => {
        d.functions[0]!.proname = "unexpected";
      },
    },
    {
      code: "STRUCTURE_FUNCTION_OWNER",
      mutate: (d) => {
        d.functions[0]!.owner = "other";
      },
    },
    {
      code: "STRUCTURE_FUNCTION_PUBLIC",
      mutate: (d) => {
        d.functions[0]!.public = true;
      },
    },
    {
      code: "STRUCTURE_FUNCTION_APP",
      mutate: (d) => {
        d.functions[0]!.app = false;
      },
    },
    {
      code: "STRUCTURE_FUNCTION_PATH",
      mutate: (d) => {
        d.functions[0]!.proconfig = ["search_path=public"];
      },
    },
    {
      code: "STRUCTURE_FUNCTION_SECURITY",
      mutate: (d) => {
        d.functions[0]!.prosecdef = false;
      },
    },
    {
      code: "STRUCTURE_ACL",
      mutate: (d) => {
        d.acl[0]!.history_access = true;
      },
    },
  ];
  it.each(cases)(
    "preserva proteção existente e identifica $code",
    async ({ code, mutate }) => {
      const { data, reader } = catalogFixture();
      mutate(data);
      await expect(verifyMemberStructure(reader)).rejects.toMatchObject({
        code,
        message: "Verificação estrutural incompatível.",
      });
    },
  );
  it("transporta só código permitido ao relatório, sem valores ou detalhes da falha", async () => {
    const { data, reader } = catalogFixture();
    data.constraints[0]!.conname = "private-db-marker-token-value";
    let failure: unknown;
    try {
      await verifyMemberStructure(reader);
    } catch (error) {
      failure = error;
    }
    const code = safeFailureCode(failure);
    expect(code).toBe("STRUCTURE_CHECK_NAMES");
    const report: MemberReport = {
      suite: "organizations-0003",
      runId: "11111111-1111-4111-8111-111111111111",
      phase: "after",
      target: integrationTarget,
      identities: [{ role: "routepay_migrator", version: 180006 }],
      migrations: migrationChecksums,
      results: [
        { id: "structure", status: "REPROVADO", codes: [code], metrics: {} },
      ],
      totals: { passed: 0, failed: 1, pending: 0 },
      leftovers: {
        inspected: false,
        users: 0,
        accounts: 0,
        organizations: 0,
        memberships: 0,
        invitations: 0,
      },
      conclusion: "BLOQUEADA",
      migrationsExecuted: false,
      realInvitationAcceptanceReady: false,
      limits: memberLimits,
    };
    const json = JSON.stringify(validateMemberReport(report, ["structure"]));
    expect(json).toContain("STRUCTURE_CHECK_NAMES");
    expect(json).not.toContain("private-db-marker-token-value");
    expect(JSON.stringify(failure)).not.toContain(
      "private-db-marker-token-value",
    );
    expect(Object.keys(failure as object)).toEqual(["code"]);
    expect(
      structureFailureCodes.every((code) => safeFailureCode({ code }) === code),
    ).toBe(true);
    expect(
      safeFailureCode({ code: "STRUCTURE_PRIVATE_VALUE", message: "private" }),
    ).toBe("UNEXPECTED");
  });
});
