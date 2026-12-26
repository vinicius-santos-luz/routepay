import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  integrationTarget,
  IntegrationSafetyError,
} from "./postgres-target.ts";
import { structureFailureCodes } from "./member-structure.ts";

export const migrationChecksums = Object.freeze({
  "0001_better_auth.sql":
    "9fc3fc47f41c6bd5f864539fee7426ba7380a00cc17abef2b3e7920979424ec1",
  "0002_organizations.sql":
    "d2d720527711c52ec5ed23fbaba6876e6bf6cd822b8ee244c507f89f9bf253b0",
  "0003_organization_members.sql":
    "4d70a5964df1515c14296846bf37b50fd5fd09472376c73c09c5094a8569cfe1",
});
export type MemberPhase = "before" | "after" | "suite";
export type TestCredentials = { app: string; migrator: string };
export function requireIsolatedMigrationTarget(
  target: { host: string; port: number; database: string; user: string },
  cluster: string,
) {
  if (
    target.host !== integrationTarget.host ||
    target.port !== integrationTarget.port ||
    target.database !== integrationTarget.database ||
    target.user !== integrationTarget.owner ||
    cluster !== integrationTarget.cluster
  )
    throw new IntegrationSafetyError();
}
export function requireTestCredentials(value: unknown): TestCredentials {
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).sort().join(",") !== "app,migrator" ||
    !("app" in value) ||
    !("migrator" in value) ||
    typeof value.app !== "string" ||
    typeof value.migrator !== "string" ||
    !value.app ||
    !value.migrator ||
    value.app.length > 1024 ||
    value.migrator.length > 1024
  )
    throw new IntegrationSafetyError();
  return { app: value.app, migrator: value.migrator };
}
export function memberCommand(args: readonly string[]): {
  mode: "--self-check" | "--provide-credentials" | "--listen";
  phase: MemberPhase;
} {
  const mode = args[0];
  if (
    args.length === 1 &&
    (mode === "--self-check" || mode === "--provide-credentials")
  )
    return { mode, phase: "suite" as MemberPhase };
  const phases = {
    "--listen": "suite",
    "--preflight-before": "before",
    "--preflight-after": "after",
  } as const;
  if (
    !mode ||
    !Object.hasOwn(phases, mode) ||
    args.length !== 2 ||
    args[1] !== `--confirm-isolated=${integrationTarget.cluster}`
  )
    throw new IntegrationSafetyError();
  return {
    mode: "--listen" as const,
    phase: phases[mode as keyof typeof phases],
  };
}
export async function verifyMigrationSources() {
  for (const [name, expected] of Object.entries(migrationChecksums)) {
    const source = await readFile(
      new URL(`../../db/migrations/${name}`, import.meta.url),
    );
    if (createHash("sha256").update(source).digest("hex") !== expected)
      throw new IntegrationSafetyError();
  }
}
export function verifyMigrationHistory(
  rows: readonly Record<string, unknown>[],
  phase: MemberPhase,
) {
  const names = Object.keys(migrationChecksums).slice(
    0,
    phase === "before" ? 2 : 3,
  );
  if (rows.length !== names.length) throw new IntegrationSafetyError();
  rows.forEach((row, index) => {
    const name = names[index];
    if (
      !name ||
      row.name !== name ||
      row.checksum !==
        migrationChecksums[name as keyof typeof migrationChecksums]
    )
      throw new IntegrationSafetyError();
  });
}

export const clusterProofQuery =
  "SELECT name, context, pending_restart FROM pg_catalog.pg_settings WHERE name='cluster_name'";
export function verifyClusterProof(row: Record<string, unknown> | undefined) {
  if (
    !row ||
    row.name !== "cluster_name" ||
    row.context !== "postmaster" ||
    row.pending_restart !== false
  )
    throw new IntegrationSafetyError();
}
export const fixtureUserLabels = [
  "ownerA",
  "adminA",
  "operatorA",
  "ownerB",
  "outsider",
  "removed",
  "suspended",
  "unverified",
  "noGoogle",
  "repo",
  "raceA",
  "raceB",
  "expiry",
  "rollback",
  "fault",
  "uncertain",
] as const;
export type FixtureUser = (typeof fixtureUserLabels)[number];
export function fixtureId(runId: string, label: string) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(runId))
    throw new IntegrationSafetyError();
  // UUIDv8: SHA-256 namespace derivation. Reconstructable without a file of identities.
  const bytes = createHash("sha256")
    .update(`routepay-it-0003:${runId}:${label}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 15) | 128;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
export const failureCodes = [
  "42501",
  "22023",
  "22P02",
  "23502",
  "23503",
  "23505",
  "23514",
  "55P03",
  "40P01",
  "57P01",
  "57014",
  "08006",
  "25P02",
  "42883",
  "42P01",
  "TARGET_MISMATCH",
  "ASSERTION_FAILED",
  "INTERRUPTED",
  "UNEXPECTED",
  "CLEANUP_TIMEOUT",
  "CLEANUP_FAILED",
  ...structureFailureCodes,
] as const;
export type FailureCode = (typeof failureCodes)[number];
export function safeFailureCode(error: unknown): FailureCode {
  if (error instanceof IntegrationSafetyError) return "TARGET_MISMATCH";
  const code =
    error && typeof error === "object" && "code" in error
      ? error.code
      : undefined;
  return failureCodes.includes(code as FailureCode)
    ? (code as FailureCode)
    : "UNEXPECTED";
}
export interface MemberResult {
  id: string;
  status: "APROVADO" | "REPROVADO" | "PENDENTE";
  codes: FailureCode[];
  metrics: Record<string, number | boolean>;
}
export interface MemberReport {
  suite: "organizations-0003";
  runId: string;
  phase: MemberPhase;
  target: typeof integrationTarget;
  identities: { role: "routepay_app" | "routepay_migrator"; version: number }[];
  migrations: typeof migrationChecksums;
  results: MemberResult[];
  totals: { passed: number; failed: number; pending: number };
  leftovers: {
    inspected: boolean;
    users: number;
    accounts: number;
    organizations: number;
    memberships: number;
    invitations: number;
  };
  conclusion: "APROVADA" | "BLOQUEADA";
  migrationsExecuted: false;
  realInvitationAcceptanceReady: false;
  limits: readonly string[];
}
const metricNames = [
  "rows",
  "objects",
  "indexes",
  "constraints",
  "policies",
  "functions",
  "owners",
  "memberships",
  "invitations",
  "accepted",
  "revoked",
  "pending",
  "blocked",
  "independent",
  "rollback",
  "sameBackend",
  "cleared",
  "discarded",
  "commitsSent",
  "ackSuppressed",
  "syntheticIdentity",
  "checksums",
  "contextForgery",
  "rlsTables",
  "atomic",
  "expired",
];
/** Closed report contract: no free-text errors, emails, tokens, hashes or row IDs. */
export function validateMemberReport(
  report: MemberReport,
  allowedIds: readonly string[],
): MemberReport {
  const keys = [
    "suite",
    "runId",
    "phase",
    "target",
    "identities",
    "migrations",
    "results",
    "totals",
    "leftovers",
    "conclusion",
    "migrationsExecuted",
    "realInvitationAcceptanceReady",
    "limits",
  ].sort();
  if (
    Object.keys(report).sort().join() !== keys.join() ||
    report.suite !== "organizations-0003" ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(report.runId) ||
    !["before", "after", "suite"].includes(report.phase) ||
    report.migrationsExecuted !== false ||
    report.realInvitationAcceptanceReady !== false ||
    !["APROVADA", "BLOQUEADA"].includes(report.conclusion) ||
    JSON.stringify(report.target) !== JSON.stringify(integrationTarget) ||
    JSON.stringify(report.migrations) !== JSON.stringify(migrationChecksums)
  )
    throw new IntegrationSafetyError();
  for (const identity of report.identities) {
    if (
      Object.keys(identity).sort().join() !== "role,version" ||
      !["routepay_app", "routepay_migrator"].includes(identity.role) ||
      !Number.isInteger(identity.version) ||
      identity.version < 180000
    )
      throw new IntegrationSafetyError();
  }
  for (const result of report.results) {
    if (
      Object.keys(result).sort().join() !== "codes,id,metrics,status" ||
      !allowedIds.includes(result.id) ||
      !["APROVADO", "REPROVADO", "PENDENTE"].includes(result.status) ||
      result.codes.some((code) => !failureCodes.includes(code))
    )
      throw new IntegrationSafetyError();
    for (const [key, value] of Object.entries(result.metrics))
      if (
        !metricNames.includes(key) ||
        !(
          typeof value === "boolean" ||
          (typeof value === "number" && Number.isFinite(value) && value >= 0)
        )
      )
        throw new IntegrationSafetyError();
  }
  if (
    report.results.length !== allowedIds.length ||
    new Set(allowedIds).size !== allowedIds.length ||
    report.results.some((result, index) => result.id !== allowedIds[index])
  )
    throw new IntegrationSafetyError();
  if (
    Object.keys(report.totals).sort().join() !== "failed,passed,pending" ||
    Object.keys(report.leftovers).sort().join() !==
      "accounts,inspected,invitations,memberships,organizations,users"
  )
    throw new IntegrationSafetyError();
  for (const value of [
    ...Object.values(report.totals),
    ...Object.values(report.leftovers),
  ])
    if (!(
      typeof value === "boolean" ||
      (Number.isInteger(value) && Number(value) >= 0)
    ))
      throw new IntegrationSafetyError();
  const totals = { passed: 0, failed: 0, pending: 0 };
  for (const result of report.results)
    totals[
      result.status === "APROVADO"
        ? "passed"
        : result.status === "REPROVADO"
          ? "failed"
          : "pending"
    ]++;
  if (
    JSON.stringify(report.totals) !== JSON.stringify(totals) ||
    (report.conclusion === "APROVADA" &&
      (totals.failed > 0 || totals.pending > 0))
  )
    throw new IntegrationSafetyError();
  const expectedLimits = [
    "SYNTHETIC_IDENTITIES_NOT_GOOGLE_AUTH",
    "FRESH_EMAIL_PROOF_NOT_IMPLEMENTED",
    "INVITATION_RLS_DENIAL_MASKED_BY_ACL",
    "COMMIT_ACK_FAULT_INJECTION_NOT_TCP_PROOF",
    "NO_HTTP_SUITE",
    "COMMITTED_FIXTURES_RETAINED",
  ];
  if (JSON.stringify(report.limits) !== JSON.stringify(expectedLimits))
    throw new IntegrationSafetyError();
  return report;
}
export const memberLimits = [
  "SYNTHETIC_IDENTITIES_NOT_GOOGLE_AUTH",
  "FRESH_EMAIL_PROOF_NOT_IMPLEMENTED",
  "INVITATION_RLS_DENIAL_MASKED_BY_ACL",
  "COMMIT_ACK_FAULT_INJECTION_NOT_TCP_PROOF",
  "NO_HTTP_SUITE",
  "COMMITTED_FIXTURES_RETAINED",
] as const;
