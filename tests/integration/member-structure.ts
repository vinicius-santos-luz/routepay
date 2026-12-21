/** Read-only catalog checks. No connection, environment or driver initialization. */
export const structureFailureCodes = [
  "STRUCTURE_TABLE_COUNT",
  "STRUCTURE_TABLE_NAMES",
  "STRUCTURE_TABLE_OWNER",
  "STRUCTURE_RLS",
  "STRUCTURE_POLICY_COUNT",
  "STRUCTURE_POLICY_DEFINITION",
  "STRUCTURE_CONSTRAINT_METADATA",
  "STRUCTURE_CONSTRAINT_TYPE",
  "STRUCTURE_CHECK_COUNT",
  "STRUCTURE_FK_COUNT",
  "STRUCTURE_NOT_NULL_COUNT",
  "STRUCTURE_PK_COUNT",
  "STRUCTURE_UNIQUE_COUNT",
  "STRUCTURE_CONSTRAINT_VALIDATED",
  "STRUCTURE_CONSTRAINT_ENFORCED",
  "STRUCTURE_FK_RESTRICT",
  "STRUCTURE_CHECK_NAMES",
  "STRUCTURE_NOT_NULL_COLUMNS",
  "STRUCTURE_PK_COLUMNS",
  "STRUCTURE_UNIQUE_COLUMNS",
  "STRUCTURE_FK_TARGETS",
  "STRUCTURE_INDEX_COUNT",
  "STRUCTURE_INDEX_VALID",
  "STRUCTURE_INDEX_OWNER",
  "STRUCTURE_FUNCTION_COUNT",
  "STRUCTURE_FUNCTION_NAMES",
  "STRUCTURE_FUNCTION_OWNER",
  "STRUCTURE_FUNCTION_PUBLIC",
  "STRUCTURE_FUNCTION_APP",
  "STRUCTURE_FUNCTION_PATH",
  "STRUCTURE_FUNCTION_SECURITY",
  "STRUCTURE_ACL",
] as const;
export type StructureFailureCode = (typeof structureFailureCodes)[number];
export class StructureValidationError extends Error {
  readonly code: StructureFailureCode;
  constructor(code: StructureFailureCode) {
    // Never retain catalog rows, actual values, driver errors or assertion details.
    super("Verificação estrutural incompatível.");
    this.code = code;
  }
}
function check(
  condition: unknown,
  code: StructureFailureCode,
): asserts condition {
  if (!condition) throw new StructureValidationError(code);
}
function sameStrings(actual: unknown, expected: readonly string[]) {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((value, index) => value === expected[index])
  );
}
const checkNames = [
  "organization_invitations_email",
  "organization_invitations_role",
  "organization_invitations_hash",
  "organization_invitations_status",
  "organization_invitations_lifetime",
  "organization_invitations_acceptance",
  "organization_invitations_revocation",
];
const notNullColumns = [
  "id",
  "organization_id",
  "recipient_email",
  "role",
  "token_hash",
  "status",
  "created_by_user_id",
  "created_at",
  "expires_at",
];
const foreignKeys = [
  ["organization_id", "organizations"],
  ["created_by_user_id", "auth_users"],
  ["accepted_by_user_id", "auth_users"],
  ["accepted_membership_id", "organization_memberships"],
  ["revoked_by_user_id", "auth_users"],
] as const;

export const invitationConstraintsQuery = `SELECT c.conname, c.contype,
  c.convalidated, c.conenforced, c.confupdtype, c.confdeltype,
  ARRAY(SELECT a.attname::text
    FROM pg_catalog.unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid=c.conrelid AND a.attnum=k.attnum
    ORDER BY k.ord) AS column_names,
  n.nspname AS foreign_schema, r.relname AS foreign_table,
  ARRAY(SELECT a.attname::text
    FROM pg_catalog.unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid=c.confrelid AND a.attnum=k.attnum
    ORDER BY k.ord) AS foreign_column_names
FROM pg_catalog.pg_constraint AS c
LEFT JOIN pg_catalog.pg_class AS r ON r.oid=c.confrelid
LEFT JOIN pg_catalog.pg_namespace AS n ON n.oid=r.relnamespace
WHERE c.conrelid='public.organization_invitations'::regclass`;

export function verifyInvitationConstraints(input: unknown) {
  check(Array.isArray(input), "STRUCTURE_CONSTRAINT_METADATA");
  check(
    input.every(
      (row) =>
        row &&
        typeof row === "object" &&
        !Array.isArray(row) &&
        typeof row.conname === "string" &&
        row.conname.length > 0,
    ),
    "STRUCTURE_CONSTRAINT_METADATA",
  );
  const rows = input as Record<string, unknown>[];
  check(
    new Set(rows.map((row) => row.conname)).size === rows.length,
    "STRUCTURE_CONSTRAINT_METADATA",
  );
  check(
    rows.every((row) =>
      ["c", "f", "n", "p", "u"].includes(row.contype as string),
    ),
    "STRUCTURE_CONSTRAINT_TYPE",
  );
  const byType = (type: string) => rows.filter((row) => row.contype === type);
  // PostgreSQL 18 stores NOT NULL in pg_constraint, including the PK's id.
  // Validate each category; the total alone would accept a wrong composition.
  check(byType("c").length === 7, "STRUCTURE_CHECK_COUNT");
  check(byType("f").length === 5, "STRUCTURE_FK_COUNT");
  check(byType("n").length === 9, "STRUCTURE_NOT_NULL_COUNT");
  check(byType("p").length === 1, "STRUCTURE_PK_COUNT");
  check(byType("u").length === 2, "STRUCTURE_UNIQUE_COUNT");
  check(
    rows.every((row) => row.convalidated === true),
    "STRUCTURE_CONSTRAINT_VALIDATED",
  );
  check(
    rows.every((row) => row.conenforced === true),
    "STRUCTURE_CONSTRAINT_ENFORCED",
  );
  check(
    byType("f").every(
      (row) => row.confupdtype === "r" && row.confdeltype === "r",
    ),
    "STRUCTURE_FK_RESTRICT",
  );
  check(
    checkNames.every((name) => byType("c").some((row) => row.conname === name)),
    "STRUCTURE_CHECK_NAMES",
  );
  check(
    notNullColumns.every((column) =>
      byType("n").some((row) => sameStrings(row.column_names, [column])),
    ),
    "STRUCTURE_NOT_NULL_COLUMNS",
  );
  check(
    sameStrings(byType("p")[0]?.column_names, ["id"]),
    "STRUCTURE_PK_COLUMNS",
  );
  check(
    ["token_hash", "accepted_membership_id"].every((column) =>
      byType("u").some((row) => sameStrings(row.column_names, [column])),
    ),
    "STRUCTURE_UNIQUE_COLUMNS",
  );
  check(
    foreignKeys.every(([column, table]) =>
      byType("f").some(
        (row) =>
          sameStrings(row.column_names, [column]) &&
          row.foreign_schema === "public" &&
          row.foreign_table === table &&
          sameStrings(row.foreign_column_names, ["id"]),
      ),
    ),
    "STRUCTURE_FK_TARGETS",
  );
}

interface CatalogReader {
  query(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[] }>;
}
export async function verifyMemberStructure(c: CatalogReader) {
  const tableNames = [
    "auth_users",
    "auth_accounts",
    "auth_sessions",
    "auth_verifications",
    "routepay_schema_migrations",
    "organizations",
    "organization_memberships",
    "organization_invitations",
  ];
  const tables = (
    await c.query(
      "SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,pg_get_userbyid(c.relowner) AS owner FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND c.relkind='r'",
      [tableNames],
    )
  ).rows;
  check(tables.length === 8, "STRUCTURE_TABLE_COUNT");
  check(
    tableNames.every((name) => tables.some((row) => row.relname === name)),
    "STRUCTURE_TABLE_NAMES",
  );
  check(
    tables.every((row) => row.owner === "routepay_migrator"),
    "STRUCTURE_TABLE_OWNER",
  );
  check(
    tables
      .filter((row) =>
        [
          "organizations",
          "organization_memberships",
          "organization_invitations",
        ].includes(row.relname as string),
      )
      .every((row) => row.relrowsecurity === true),
    "STRUCTURE_RLS",
  );
  const policy = (
    await c.query(
      "SELECT polpermissive,polcmd,pg_get_expr(polqual,polrelid) AS read,pg_get_expr(polwithcheck,polrelid) AS write,polroles=ARRAY[(SELECT oid FROM pg_roles WHERE rolname='routepay_app')] AS role FROM pg_policy WHERE polrelid='public.organization_invitations'::regclass",
    )
  ).rows;
  check(policy.length === 1, "STRUCTURE_POLICY_COUNT");
  const definition = policy[0];
  check(
    definition?.polpermissive === false &&
      definition.polcmd === "*" &&
      definition.read === "false" &&
      definition.write === "false" &&
      definition.role === true,
    "STRUCTURE_POLICY_DEFINITION",
  );
  verifyInvitationConstraints((await c.query(invitationConstraintsQuery)).rows);
  const indexes = (
    await c.query(
      "SELECT i.indisvalid,i.indisready,pg_get_userbyid(ic.relowner) AS owner FROM pg_index i JOIN pg_class ic ON ic.oid=i.indexrelid WHERE i.indrelid='public.organization_invitations'::regclass",
    )
  ).rows;
  check(indexes.length === 8, "STRUCTURE_INDEX_COUNT");
  check(
    indexes.every((row) => row.indisvalid === true && row.indisready === true),
    "STRUCTURE_INDEX_VALID",
  );
  check(
    indexes.every((row) => row.owner === "routepay_migrator"),
    "STRUCTURE_INDEX_OWNER",
  );
  const allowed = [
    "routepay_list_members",
    "routepay_create_invitation",
    "routepay_list_invitations",
    "routepay_revoke_invitation",
    "routepay_preview_invitation",
    "routepay_accept_invitation",
  ];
  const names = [
    ...allowed,
    "routepay_invitation_email_valid",
    "routepay_guard_invitation",
    "routepay_member_actor",
    "routepay_member_role",
    "routepay_check_invitation",
  ];
  const functions = (
    await c.query(
      "SELECT p.proname,p.prosecdef,p.proconfig,pg_get_userbyid(p.proowner) AS owner,has_function_privilege('routepay_app',p.oid,'EXECUTE') AS app,EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=ANY($1::text[])",
      [names],
    )
  ).rows;
  check(functions.length === 11, "STRUCTURE_FUNCTION_COUNT");
  check(
    names.every((name) => functions.some((fn) => fn.proname === name)),
    "STRUCTURE_FUNCTION_NAMES",
  );
  for (const fn of functions) {
    check(fn.owner === "routepay_migrator", "STRUCTURE_FUNCTION_OWNER");
    check(fn.public === false, "STRUCTURE_FUNCTION_PUBLIC");
    check(
      fn.app === allowed.includes(fn.proname as string),
      "STRUCTURE_FUNCTION_APP",
    );
    check(
      Array.isArray(fn.proconfig) &&
        fn.proconfig.includes("search_path=pg_catalog, pg_temp"),
      "STRUCTURE_FUNCTION_PATH",
    );
    check(
      fn.prosecdef ===
        (allowed.includes(fn.proname as string) ||
          fn.proname === "routepay_guard_invitation"),
      "STRUCTURE_FUNCTION_SECURITY",
    );
  }
  const acl = (
    await c.query(
      "SELECT has_table_privilege('routepay_app','public.organization_invitations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') AS table_access,has_table_privilege('routepay_app','public.routepay_schema_migrations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') AS history_access,pg_has_role('routepay_app','routepay_migrator','MEMBER') AS inherited,has_schema_privilege('routepay_app','public','CREATE') AS ddl",
    )
  ).rows[0];
  check(
    acl?.table_access === false &&
      acl.history_access === false &&
      acl.inherited === false &&
      acl.ddl === false,
    "STRUCTURE_ACL",
  );
  return {
    objects: 8,
    indexes: 8,
    constraints: 24,
    functions: 11,
    rlsTables: 3,
  };
}
