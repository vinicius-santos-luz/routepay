import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { MemberActor } from "../../src/modules/organizations/application/member-access.ts";
import { memberUseCases } from "../../src/modules/organizations/application/member-use-cases.ts";
import { OrganizationError } from "../../src/modules/organizations/domain/errors.ts";
import { PostgresMemberRepository } from "../../src/modules/organizations/infrastructure/postgres-member-repository.ts";
import { invitationTokens } from "../../src/modules/organizations/infrastructure/invitation-tokens.ts";
import { withOrganizationTransaction } from "../../src/server/db/organization-transaction.ts";
import {
  identityQuery,
  integrationTarget,
  verifyIdentity,
  IntegrationSafetyError,
} from "./postgres-target.ts";
import {
  fixtureId,
  fixtureUserLabels,
  migrationChecksums,
  memberLimits,
  requireTestCredentials,
  safeFailureCode,
  validateMemberReport,
  verifyMigrationHistory,
  verifyMigrationSources,
  type FixtureUser,
  type FailureCode,
  type MemberPhase,
  type MemberReport,
} from "./member-contract.ts";
import { memberRuntime } from "./member-runtime.ts";
import { verifyMemberStructure } from "./member-structure.ts";
import { checkLastOwnerRace } from "./member-owner-race.ts";

type Evidence = {
  codes?: FailureCode[];
  metrics?: Record<string, number | boolean>;
};
type Case = { id: string; work(): Promise<Evidence | void> };
const settle = <T>(value: Promise<T>) =>
  value.then(
    (result) => ({ ok: true as const, result }),
    (error: unknown) => ({ ok: false as const, error }),
  );
async function rejected(
  work: () => Promise<unknown>,
  codes: readonly FailureCode[],
) {
  try {
    await work();
  } catch (error) {
    const code = safeFailureCode(error);
    assert(codes.includes(code));
    return code;
  }
  assert.fail("EXPECTED_FAILURE");
}
async function probe(
  client: PoolClient,
  work: () => Promise<unknown>,
  codes: readonly FailureCode[],
) {
  await client.query("SAVEPOINT expected_failure");
  try {
    return await rejected(work, codes);
  } finally {
    await client.query("ROLLBACK TO SAVEPOINT expected_failure");
    await client.query("RELEASE SAVEPOINT expected_failure");
  }
}

/** Prepared real suite: never invoked on import. No migrations or auth configuration. */
export async function runMemberIntegration(
  input: unknown,
  phase: MemberPhase = "suite",
  signal = new AbortController().signal,
) {
  const credentials = requireTestCredentials(input); // No env/URL fallback; before Pool construction.
  if (!["before", "after", "suite"].includes(phase))
    throw new IntegrationSafetyError();
  await verifyMigrationSources();
  const runId = randomUUID();
  const rt = memberRuntime(credentials, runId, signal);
  const users = Object.fromEntries(
    fixtureUserLabels.map((label) => [
      label,
      fixtureId(runId, `user:${label}`),
    ]),
  ) as Record<FixtureUser, string>;
  const orgs = {
    alfa: fixtureId(runId, "org:alfa"),
    beta: fixtureId(runId, "org:beta"),
    inactive: fixtureId(runId, "org:inactive"),
  };
  const memberId = (label: FixtureUser, org = "alfa") =>
    fixtureId(runId, `membership:${org}:${label}`);
  const email = (label: FixtureUser) =>
    `it3-${runId}-${label.toLowerCase()}@example.invalid`;
  const actor = (label: FixtureUser) =>
    MemberActor.fromSession(async () => ({
      id: users[label],
      email: email(label),
      emailVerified: label !== "unverified",
    }));
  const repo = new PostgresMemberRepository(() => rt.guard("routepay_app"));
  const service = (label: FixtureUser) =>
    memberUseCases(
      async () => ({
        id: users[label],
        email: email(label),
        emailVerified: label !== "unverified",
      }),
      repo,
      invitationTokens,
    );
  const cases: Case[] = [];
  const add = (id: string, work: Case["work"]) => cases.push({ id, work });
  let fixtureWrites = false;
  const report: MemberReport = {
    suite: "organizations-0003",
    runId,
    phase,
    target: integrationTarget,
    identities: [],
    migrations: migrationChecksums,
    results: [],
    totals: { passed: 0, failed: 0, pending: 0 },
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
  async function countMembership(label: FixtureUser, org = orgs.alfa) {
    return rt.withClient("routepay_migrator", async (c) =>
      Number(
        (
          await c.query(
            "SELECT count(*)::integer AS n FROM public.organization_memberships WHERE organization_id=$1 AND user_id=$2",
            [org, users[label]],
          )
        ).rows[0]?.n,
      ),
    );
  }
  async function invitationState(id: string) {
    return rt.withClient(
      "routepay_migrator",
      async (c) =>
        (
          await c.query(
            "SELECT status,accepted_membership_id,accepted_by_user_id,revoked_at,token_hash FROM public.organization_invitations WHERE id=$1 AND organization_id=ANY($2::uuid[])",
            [id, Object.values(orgs)],
          )
        ).rows[0],
    );
  }
  async function issue(
    c: PoolClient,
    recipient: FixtureUser,
    role = "OPERATOR",
    issuer: FixtureUser = "ownerA",
    org = orgs.alfa,
  ) {
    const token = randomBytes(32).toString("base64url");
    const hash = createHash("sha256").update(token).digest("hex");
    await rt.actor(c, users[issuer]);
    const id = (
      await c.query(
        "SELECT public.routepay_create_invitation($1,$2,$3,$4,$5) AS id",
        [org, email(issuer), email(recipient), role, hash],
      )
    ).rows[0]?.id as string;
    assert.equal(typeof id, "string");
    return { id, hash, token };
  }
  async function committedInvite(
    recipient: FixtureUser,
    role = "OPERATOR",
    issuer: FixtureUser = "ownerA",
  ) {
    return rt.tx(
      "routepay_app",
      users[issuer],
      (c) => issue(c, recipient, role, issuer),
      true,
    );
  }
  async function accept(c: PoolClient, label: FixtureUser, hash: string) {
    await rt.actor(c, users[label]);
    return c.query("SELECT public.routepay_accept_invitation($1,$2) AS id", [
      hash,
      email(label),
    ]);
  }
  async function revoke(
    c: PoolClient,
    id: string,
    label: FixtureUser = "ownerA",
    org = orgs.alfa,
  ) {
    await rt.actor(c, users[label]);
    return c.query("SELECT public.routepay_revoke_invitation($1,$2,$3)", [
      org,
      email(label),
      id,
    ]);
  }
  async function changeMember(
    label: FixtureUser,
    role: string,
    status: string,
  ) {
    await rt.tx(
      "routepay_migrator",
      null,
      async (c) => {
        await c.query(
          "SELECT id FROM public.organizations WHERE id=$1 FOR UPDATE",
          [orgs.alfa],
        );
        await c.query(
          "UPDATE public.organization_memberships SET role=$3,status=$4,removed_at=CASE WHEN $4='REMOVED' THEN clock_timestamp() ELSE NULL END WHERE organization_id=$1 AND user_id=$2",
          [orgs.alfa, users[label], role, status],
        );
      },
      true,
    );
  }
  async function orgStatus(status: "ACTIVE" | "INACTIVE") {
    await rt.tx(
      "routepay_migrator",
      null,
      async (c) => {
        await c.query(
          "SELECT id FROM public.organizations WHERE id=$1 FOR UPDATE",
          [orgs.alfa],
        );
        await c.query(
          "UPDATE public.organizations SET status=$2,deactivated_at=CASE WHEN $2='INACTIVE' THEN clock_timestamp() ELSE NULL END WHERE id=$1",
          [orgs.alfa, status],
        );
      },
      true,
    );
  }
  add("target", async () => {
    for (const role of ["routepay_app", "routepay_migrator"] as const)
      await rt.withClient(role, async (c) => {
        const identity = verifyIdentity(
          (await c.query(identityQuery)).rows[0],
          role,
        );
        report.identities.push({ role, version: identity.version });
      });
    return { metrics: { independent: 2 } };
  });
  add("history", async () => {
    await rt.withClient("routepay_migrator", async (c) => {
      verifyMigrationHistory(
        (
          await c.query(
            "SELECT name,checksum FROM public.routepay_schema_migrations ORDER BY name",
          )
        ).rows,
        phase,
      );
      const exists = (
        await c.query(
          "SELECT to_regclass('public.organization_invitations') IS NOT NULL AS present",
        )
      ).rows[0]?.present;
      assert.equal(exists, phase !== "before");
    });
    return { metrics: { checksums: phase === "before" ? 2 : 3 } };
  });
  if (phase !== "before")
    add("structure", async () => ({
      metrics: await rt.withClient("routepay_migrator", verifyMemberStructure),
    }));
  if (phase === "suite") {
    add("fixtures", async () => {
      await rt.tx(
        "routepay_migrator",
        null,
        async (c) => {
          assert.equal(
            (
              await c.query(
                "SELECT count(*)::integer AS n FROM public.auth_users WHERE id=ANY($1::uuid[])",
                [[...Object.values(users), fixtureId(runId, "missing-user")]],
              )
            ).rows[0]?.n,
            0,
          );
          assert.equal(
            (
              await c.query(
                "SELECT count(*)::integer AS n FROM public.organizations WHERE id=ANY($1::uuid[])",
                [[...Object.values(orgs), fixtureId(runId, "missing-org")]],
              )
            ).rows[0]?.n,
            0,
          );
          fixtureWrites = true;
          for (const label of fixtureUserLabels) {
            await c.query(
              "INSERT INTO public.auth_users(id,name,email,email_verified) VALUES($1,$2,$3,$4)",
              [
                users[label],
                `Fixture 0003 ${runId} ${label}`,
                email(label),
                label !== "unverified",
              ],
            );
            if (label !== "noGoogle")
              await c.query(
                "INSERT INTO public.auth_accounts(id,user_id,provider_id,account_id) VALUES($1,$2,'google',$3)",
                [
                  fixtureId(runId, `account:${label}`),
                  users[label],
                  `it3-${runId}-${label}`,
                ],
              );
          }
          for (const [label, id] of Object.entries(orgs))
            await c.query(
              "INSERT INTO public.organizations(id,name,created_by_user_id,status,deactivated_at) VALUES($1,$2,$3,$4,CASE WHEN $4='INACTIVE' THEN clock_timestamp() ELSE NULL END)",
              [
                id,
                `IT0003 ${runId} ${label}`,
                users[label === "beta" ? "ownerB" : "ownerA"],
                label === "inactive" ? "INACTIVE" : "ACTIVE",
              ],
            );
          for (const [label, role, status] of [
            ["ownerA", "OWNER", "ACTIVE"],
            ["adminA", "ADMIN", "ACTIVE"],
            ["operatorA", "OPERATOR", "ACTIVE"],
            ["removed", "OPERATOR", "REMOVED"],
            ["suspended", "OPERATOR", "SUSPENDED"],
            ["noGoogle", "ADMIN", "ACTIVE"],
            ["unverified", "ADMIN", "ACTIVE"],
          ] as const)
            await c.query(
              "INSERT INTO public.organization_memberships(id,organization_id,user_id,role,status,removed_at) VALUES($1,$2,$3,$4,$5,CASE WHEN $5='REMOVED' THEN clock_timestamp() ELSE NULL END)",
              [memberId(label), orgs.alfa, users[label], role, status],
            );
          for (const [org, label] of [
            ["beta", "ownerB"],
            ["inactive", "ownerA"],
          ] as const)
            await c.query(
              "INSERT INTO public.organization_memberships(id,organization_id,user_id,role) VALUES($1,$2,$3,'OWNER')",
              [memberId(label, org), orgs[org], users[label]],
            );
        },
        true,
      );
      return { metrics: { rows: 16, memberships: 9, syntheticIdentity: true } };
    });
    for (const label of ["ownerA", "adminA", "operatorA"] as const)
      add(`isolation.members.${label}`, async () => {
        const rows = await service(label).listMembers(orgs.alfa);
        assert.equal(rows.length, 7);
        assert.deepEqual(
          rows.map((r) => r.id).sort(),
          [
            "ownerA",
            "adminA",
            "operatorA",
            "removed",
            "suspended",
            "noGoogle",
            "unverified",
          ]
            .map((l) => memberId(l as FixtureUser))
            .sort(),
        );
        await assert.rejects(
          () => service(label).listMembers(orgs.beta),
          (e) => e instanceof OrganizationError && e.code === "ACCESS_DENIED",
        );
        await rt.tx("routepay_app", users[label], async (c) => {
          const foreign = (
            await c.query("SELECT id FROM public.organizations WHERE id=$1", [
              orgs.beta,
            ])
          ).rows;
          assert.equal(foreign.length, 0);
          assert.equal(
            (
              await c.query(
                "SELECT id FROM public.organization_memberships WHERE organization_id=$1",
                [orgs.beta],
              )
            ).rows.length,
            0,
          );
        });
        return { metrics: { rows: 7, blocked: true } };
      });
    for (const label of ["ownerB", "outsider", "removed", "suspended"] as const)
      add(`isolation.denied.${label}`, async () => {
        await rt.tx("routepay_app", users[label], async (c) => {
          await probe(
            c,
            () =>
              c.query("SELECT * FROM public.routepay_list_members($1,$2)", [
                orgs.alfa,
                email(label),
              ]),
            ["42501"],
          );
          await probe(
            c,
            () =>
              c.query(
                "SELECT public.routepay_create_invitation($1,$2,$3,'OPERATOR',$4)",
                [orgs.alfa, email(label), email("outsider"), "e".repeat(64)],
              ),
            ["42501"],
          );
        });
        if (label === "ownerB")
          assert.equal((await service(label).listMembers(orgs.beta)).length, 1);
        return { codes: ["42501"], metrics: { blocked: true } };
      });
    for (const label of ["noGoogle", "unverified"] as const) {
      add(`identity.authorized-member.${label}`, async () => {
        await rt.withClient("routepay_migrator", async (c) => {
          const rows = (
            await c.query(
              "SELECT m.user_id,m.role,m.status,u.email_verified,EXISTS(SELECT 1 FROM public.auth_accounts a WHERE a.user_id=u.id AND a.provider_id='google' AND a.account_id<>'') AS google FROM public.organization_memberships m JOIN public.auth_users u ON u.id=m.user_id WHERE m.organization_id=$1 AND m.user_id=ANY($2::uuid[])",
              [orgs.alfa, [users.adminA, users[label]]],
            )
          ).rows;
          assert.equal(rows.length, 2);
          assert(
            rows.every(
              (row) => row.role === "ADMIN" && row.status === "ACTIVE",
            ),
          );
          const control = rows.find((row) => row.user_id === users.adminA);
          const subject = rows.find((row) => row.user_id === users[label]);
          assert.equal(control?.email_verified, true);
          assert.equal(control.google, true);
          assert.equal(subject?.email_verified, label !== "unverified");
          assert.equal(subject.google, label !== "noGoogle");
        });
        // Equivalent active ADMIN, differing only in the tested identity condition.
        assert.equal(
          (await service("adminA").listMembers(orgs.alfa)).length,
          7,
        );
        await rt.tx("routepay_app", users.adminA, (c) =>
          issue(c, "outsider", "OPERATOR", "adminA"),
        );
        await rt.tx("routepay_app", users[label], async (c) => {
          await probe(
            c,
            () =>
              c.query("SELECT * FROM public.routepay_list_members($1,$2)", [
                orgs.alfa,
                email(label),
              ]),
            ["42501"],
          );
          await probe(c, () => issue(c, "outsider", "OPERATOR", label), [
            "42501",
          ]);
        });
        return {
          codes: ["42501"],
          metrics: { rows: 2, blocked: true, rollback: true },
        };
      });
      add(`identity.accept.${label}`, async () => {
        // Both have an active ADMIN membership in Alfa, but neither recipient
        // nor positive control has any membership in Beta before acceptance.
        assert.equal(await countMembership(label, orgs.beta), 0);
        assert.equal(await countMembership("adminA", orgs.beta), 0);
        await rt.tx("routepay_app", users.ownerB, async (c) => {
          const invitation = await issue(
            c,
            label,
            "OPERATOR",
            "ownerB",
            orgs.beta,
          );
          const control = await issue(
            c,
            "adminA",
            "OPERATOR",
            "ownerB",
            orgs.beta,
          );
          const visible = (
            await c.query(
              "SELECT * FROM public.routepay_list_invitations($1,$2)",
              [orgs.beta, email("ownerB")],
            )
          ).rows;
          assert(
            visible.some(
              (row) =>
                row.id === invitation.id &&
                row.recipient_email === email(label) &&
                row.role === "OPERATOR",
            ),
          );
          assert.equal(
            (await accept(c, "adminA", control.hash)).rows[0]?.id,
            orgs.beta,
          );
          assert.equal(
            (
              await c.query(
                "SELECT id FROM public.organization_memberships WHERE organization_id=$1 AND user_id=$2",
                [orgs.beta, users.adminA],
              )
            ).rows.length,
            1,
          );
          await probe(c, () => accept(c, label, invitation.hash), ["42501"]);
          await rt.actor(c, users.ownerB);
          assert(
            (
              await c.query(
                "SELECT * FROM public.routepay_list_invitations($1,$2)",
                [orgs.beta, email("ownerB")],
              )
            ).rows.some((row) => row.id === invitation.id),
          );
        });
        assert.equal(await countMembership(label, orgs.beta), 0);
        assert.equal(await countMembership("adminA", orgs.beta), 0);
        return {
          codes: ["42501"],
          metrics: { blocked: true, rollback: true, memberships: 0 },
        };
      });
    }
    add("isolation.inactive-and-identifiers", async () => {
      await rt.tx("routepay_app", users.ownerA, async (c) => {
        for (const id of [orgs.inactive, fixtureId(runId, "missing-org")])
          await probe(
            c,
            () =>
              c.query(
                "SELECT * FROM public.routepay_list_members($1::uuid,$2)",
                [id, email("ownerA")],
              ),
            ["42501"],
          );
        await probe(
          c,
          () =>
            c.query("SELECT * FROM public.routepay_list_members($1::uuid,$2)", [
              "not-uuid",
              email("ownerA"),
            ]),
          ["22P02"],
        );
        await probe(
          c,
          () =>
            c.query("SELECT * FROM public.routepay_list_members($1,$2)", [
              orgs.alfa,
              email("ownerB"),
            ]),
          ["42501"],
        );
      });
      return { codes: ["42501", "22P02"] };
    });
    for (const [label, context] of [
      ["absent", null],
      ["malformed", "not-uuid"],
      ["nonexistent", fixtureId(runId, "missing-user")],
    ] as const)
      add(`context.${label}`, async () => {
        await rt.tx("routepay_app", null, async (c) => {
          await rt.actor(c, context);
          await probe(
            c,
            () =>
              c.query("SELECT * FROM public.routepay_list_members($1,$2)", [
                orgs.alfa,
                email("ownerA"),
              ]),
            ["42501"],
          );
        });
        return { codes: ["42501"] };
      });
    add("context.forgery-is-not-authentication", async () => {
      await rt.tx("routepay_app", users.ownerA, async (c) => {
        await rt.actor(c, users.ownerB);
        assert.equal(
          (
            await c.query("SELECT * FROM public.routepay_list_members($1,$2)", [
              orgs.beta,
              email("ownerB"),
            ])
          ).rows.length,
          1,
        );
      });
      return { metrics: { contextForgery: true, syntheticIdentity: true } };
    });
    const forbidden = [
      "SELECT token_hash FROM public.organization_invitations WHERE organization_id=$1",
      "INSERT INTO public.organization_invitations DEFAULT VALUES",
      "UPDATE public.organization_invitations SET status='REVOKED' WHERE organization_id=$1",
      "DELETE FROM public.organization_invitations WHERE organization_id=$1",
      "SELECT name FROM public.routepay_schema_migrations",
      "UPDATE public.organization_memberships SET role='OWNER' WHERE organization_id=$1",
      "UPDATE public.organizations SET name='forbidden' WHERE id=$1",
    ];
    for (const [i, sql] of forbidden.entries())
      add(`permissions.direct.${i}`, async () => {
        await rt.tx("routepay_app", users.ownerA, async (c) => {
          await probe(
            c,
            () => c.query(sql, sql.includes("$1") ? [orgs.alfa] : []),
            ["42501"],
          );
        });
        return { codes: ["42501"], metrics: { blocked: true } };
      });
    for (const [issuer, role, allowed] of [
      ["ownerA", "OWNER", true],
      ["ownerA", "ADMIN", true],
      ["ownerA", "OPERATOR", true],
      ["adminA", "OPERATOR", true],
      ["adminA", "OWNER", false],
      ["adminA", "ADMIN", false],
      ["operatorA", "OPERATOR", false],
      ["operatorA", "OWNER", false],
      ["operatorA", "ADMIN", false],
    ] as const)
      add(`invitations.roles.${issuer}.${role}`, async () => {
        let id = "";
        await rt.tx("routepay_app", users[issuer], async (c) => {
          if (allowed) {
            const created = await issue(c, "outsider", role, issuer);
            id = created.id;
            const row = (
              await c.query(
                "SELECT * FROM public.routepay_list_invitations($1,$2)",
                [orgs.alfa, email(issuer)],
              )
            ).rows.find((r) => r.id === id);
            assert.equal(row?.role, role);
            assert.equal(row?.recipient_email, email("outsider"));
            assert.equal(
              row.expires_at.getTime() - row.created_at.getTime(),
              72 * 3600000,
            );
          } else
            await probe(c, () => issue(c, "outsider", role, issuer), ["42501"]);
        });
        if (id) assert.equal(await invitationState(id), undefined);
        return { codes: allowed ? [] : ["42501"], metrics: { rollback: true } };
      });
    add("invitations.admin-visibility-revocation-and-idor", async () => {
      await rt.tx("routepay_app", users.ownerA, async (c) => {
        const own = await issue(c, "outsider", "OPERATOR", "adminA");
        const other = await issue(c, "repo", "OPERATOR", "ownerA");
        await rt.actor(c, users.adminA);
        assert.deepEqual(
          (
            await c.query(
              "SELECT * FROM public.routepay_list_invitations($1,$2)",
              [orgs.alfa, email("adminA")],
            )
          ).rows.map((r) => r.id),
          [own.id],
        );
        await probe(c, () => revoke(c, other.id, "adminA"), ["42501"]);
        await revoke(c, own.id, "adminA");
        await revoke(c, own.id, "adminA");
        await probe(c, () => revoke(c, other.id, "ownerA", orgs.beta), [
          "42501",
        ]);
        await rt.actor(c, users.operatorA);
        await probe(
          c,
          () =>
            c.query("SELECT * FROM public.routepay_list_invitations($1,$2)", [
              orgs.alfa,
              email("operatorA"),
            ]),
          ["42501"],
        );
      });
      return { codes: ["42501"], metrics: { revoked: true, rollback: true } };
    });
    add("invitations.binding-replay-and-existing-membership", async () => {
      await rt.withClient("routepay_migrator", async (c) =>
        assert.equal(
          (
            await c.query(
              "SELECT count(*)::integer AS n FROM public.organization_invitations WHERE token_hash=$1",
              ["f".repeat(64)],
            )
          ).rows[0]?.n,
          0,
        ),
      );
      await rt.tx("routepay_app", users.ownerA, async (c) => {
        const invitation = await issue(c, "outsider");
        await rt.actor(c, users.ownerB);
        await probe(
          c,
          () =>
            c.query("SELECT * FROM public.routepay_preview_invitation($1,$2)", [
              invitation.hash,
              email("ownerB"),
            ]),
          ["22023"],
        );
        for (const hash of ["invalid", "f".repeat(64)])
          await probe(c, () => accept(c, "outsider", hash), ["22023"]);
        await rt.actor(c, users.ownerA);
        await probe(c, () => issue(c, "outsider"), ["23505"]);
        await probe(
          c,
          () =>
            c.query(
              "SELECT public.routepay_create_invitation($1,$2,$3,'OPERATOR',$4)",
              [orgs.alfa, email("ownerA"), email("outsider"), "invalid"],
            ),
          ["22023"],
        );
        await accept(c, "outsider", invitation.hash);
        await probe(c, () => accept(c, "outsider", invitation.hash), ["22023"]);
        await rt.actor(c, users.ownerA);
        assert.equal(
          (
            await c.query("SELECT * FROM public.routepay_list_members($1,$2)", [
              orgs.alfa,
              email("ownerA"),
            ])
          ).rows.length,
          8,
        );
        for (const label of ["operatorA", "removed", "suspended"] as const) {
          const existing = await issue(c, label);
          await probe(c, () => accept(c, label, existing.hash), ["22023"]);
        }
      });
      assert.equal(await countMembership("outsider"), 0);
      return {
        codes: ["22023", "23505"],
        metrics: { rollback: true, memberships: 0 },
      };
    });
    add("invitations.revoked", async () => {
      await rt.tx("routepay_app", users.ownerA, async (c) => {
        const invitation = await issue(c, "outsider");
        await revoke(c, invitation.id);
        await probe(c, () => accept(c, "outsider", invitation.hash), ["22023"]);
      });
      assert.equal(await countMembership("outsider"), 0);
      return { codes: ["22023"], metrics: { memberships: 0 } };
    });
    const invalidSeeds: [string, unknown[], FailureCode][] = [
      ["email", ["Bad@Example.Invalid", "OPERATOR", "a".repeat(64)], "23514"],
      [
        "unicode",
        ["\u212A@example.invalid", "OPERATOR", "a".repeat(64)],
        "23514",
      ],
      ["role", [email("outsider"), "ROOT", "a".repeat(64)], "23514"],
      ["hash", [email("outsider"), "OPERATOR", "invalid"], "23514"],
      ["null-hash", [email("outsider"), "OPERATOR", null], "23502"],
    ];
    for (const [label, values, code] of invalidSeeds)
      add(`constraints.${label}`, async () => {
        await rt.tx("routepay_migrator", null, async (c) => {
          await probe(
            c,
            () =>
              c.query(
                "INSERT INTO public.organization_invitations(organization_id,recipient_email,role,token_hash,created_by_user_id) VALUES($1,$2,$3,$4,$5)",
                [orgs.alfa, ...values, users.ownerA],
              ),
            [code],
          );
        });
        return { codes: [code] };
      });
    add("constraints.foreign-keys-lifetime-and-terminal-fields", async () => {
      await rt.tx("routepay_migrator", null, async (c) => {
        const base = [
          orgs.alfa,
          email("outsider"),
          "a".repeat(64),
          users.ownerA,
        ];
        const insert =
          "INSERT INTO public.organization_invitations(organization_id,recipient_email,role,token_hash,created_by_user_id) VALUES($1,$2,'OPERATOR',$3,$4)";
        await probe(
          c,
          () =>
            c.query(insert, [
              fixtureId(runId, "missing-org"),
              ...base.slice(1),
            ]),
          ["23503"],
        );
        await probe(
          c,
          () =>
            c.query(insert, [
              ...base.slice(0, 3),
              fixtureId(runId, "missing-user"),
            ]),
          ["23503"],
        );
        await probe(
          c,
          () =>
            c.query(
              "INSERT INTO public.organization_invitations(organization_id,recipient_email,role,token_hash,created_by_user_id,expires_at) VALUES($1,$2,'OPERATOR',$3,$4,now()+interval '1 hour')",
              base,
            ),
          ["23514"],
        );
        const id = (await c.query(insert + " RETURNING id", base)).rows[0]?.id;
        await probe(
          c,
          () =>
            c.query(
              "UPDATE public.organization_invitations SET accepted_by_user_id=$2 WHERE id=$1",
              [id, users.ownerA],
            ),
          ["23514"],
        );
        await probe(
          c,
          () =>
            c.query(
              "UPDATE public.organization_invitations SET recipient_email=$2 WHERE id=$1",
              [id, email("repo")],
            ),
          ["23514"],
        );
        await probe(
          c,
          () =>
            c.query("DELETE FROM public.organization_invitations WHERE id=$1", [
              id,
            ]),
          ["23514"],
        );
        await c.query(
          "UPDATE public.organization_invitations SET status='REVOKED',revoked_at=clock_timestamp(),revoked_by_user_id=$2 WHERE id=$1",
          [id, users.ownerA],
        );
        await probe(
          c,
          () =>
            c.query(
              "UPDATE public.organization_invitations SET status='PENDING',revoked_at=NULL,revoked_by_user_id=NULL WHERE id=$1",
              [id],
            ),
          ["23514"],
        );
      });
      return { codes: ["23503", "23514"], metrics: { rollback: true } };
    });
    add("constraints.accepted-membership-must-match-organization", async () => {
      await rt.tx("routepay_migrator", null, async (c) => {
        const id = (
          await c.query(
            "INSERT INTO public.organization_invitations(organization_id,recipient_email,role,token_hash,created_by_user_id) VALUES($1,$2,'OWNER',$3,$4) RETURNING id",
            [orgs.alfa, email("ownerB"), "b".repeat(64), users.ownerA],
          )
        ).rows[0]?.id;
        await probe(
          c,
          () =>
            c.query(
              "UPDATE public.organization_invitations SET status='ACCEPTED',accepted_at=clock_timestamp(),accepted_by_user_id=$2,accepted_membership_id=$3 WHERE id=$1",
              [id, users.ownerB, memberId("ownerB", "beta")],
            ),
          ["23514"],
        );
      });
      return { codes: ["23514"], metrics: { rollback: true } };
    });
    for (const [state, role, status] of [
      ["removed", "ADMIN", "REMOVED"],
      ["suspended", "ADMIN", "SUSPENDED"],
      ["demoted", "OPERATOR", "ACTIVE"],
    ] as const)
      add(`issuer.${state}`, async () => {
        const invitation = await committedInvite(
          "outsider",
          "OPERATOR",
          "adminA",
        );
        try {
          await changeMember("adminA", role, status);
          await rt.tx("routepay_app", users.outsider, async (c) => {
            await probe(c, () => accept(c, "outsider", invitation.hash), [
              "22023",
            ]);
          });
          assert.equal(await countMembership("outsider"), 0);
          assert.equal(
            (await invitationState(invitation.id))?.status,
            "PENDING",
          );
        } finally {
          await changeMember("adminA", "ADMIN", "ACTIVE");
          await rt.tx(
            "routepay_app",
            users.ownerA,
            (c) => revoke(c, invitation.id),
            true,
          );
        }
        return { codes: ["22023"], metrics: { memberships: 0, revoked: true } };
      });
    add("issuer.owner-demoted-cannot-grant-owner", async () => {
      await changeMember("adminA", "OWNER", "ACTIVE");
      let id = "";
      try {
        const invitation = await committedInvite("outsider", "OWNER", "adminA");
        id = invitation.id;
        await changeMember("adminA", "ADMIN", "ACTIVE");
        await rt.tx("routepay_app", users.adminA, async (c) => {
          await probe(c, () => revoke(c, id, "adminA"), ["42501"]);
          assert(
            !(
              await c.query(
                "SELECT * FROM public.routepay_list_invitations($1,$2)",
                [orgs.alfa, email("adminA")],
              )
            ).rows.some((r) => r.id === id),
          );
        });
        await rt.tx("routepay_app", users.outsider, (c) =>
          probe(c, () => accept(c, "outsider", invitation.hash), ["22023"]),
        );
      } finally {
        await changeMember("adminA", "ADMIN", "ACTIVE");
        if (id)
          await rt.tx("routepay_app", users.ownerA, (c) => revoke(c, id), true);
      }
      assert.equal(await countMembership("outsider"), 0);
      return { codes: ["22023"] };
    });
    add("invitations.organization-deactivated-after-issue", async () => {
      const invitation = await committedInvite("outsider");
      try {
        await orgStatus("INACTIVE");
        await rt.tx("routepay_app", users.outsider, (c) =>
          probe(c, () => accept(c, "outsider", invitation.hash), ["22023"]),
        );
      } finally {
        await orgStatus("ACTIVE");
        await rt.tx(
          "routepay_app",
          users.ownerA,
          (c) => revoke(c, invitation.id),
          true,
        );
      }
      assert.equal(await countMembership("outsider"), 0);
      return { codes: ["22023"] };
    });
    add("application.real-repository-and-use-cases", async () => {
      const issued = await service("ownerA").createInvitation(
        orgs.alfa,
        email("repo"),
        "OPERATOR",
      );
      const stored = await invitationState(issued.invitation.id);
      assert.equal(
        stored?.token_hash,
        createHash("sha256").update(issued.token).digest("hex"),
      );
      assert.equal(
        (await service("repo").previewInvitation(issued.token)).organizationId,
        orgs.alfa,
      );
      await assert.rejects(
        () => service("repo").acceptInvitation(issued.token),
        (e) =>
          e instanceof OrganizationError &&
          e.code === "INVITATION_ACCEPTANCE_BLOCKED",
      );
      assert.equal(await countMembership("repo"), 0);
      const final = await invitationState(issued.invitation.id);
      assert.equal(final?.status, "PENDING");
      assert.equal(final.accepted_by_user_id, null);
      await rt.tx(
        "routepay_app",
        users.ownerA,
        (c) => revoke(c, issued.invitation.id),
        true,
      );
      return {
        metrics: { accepted: false, memberships: 0, syntheticIdentity: true },
      };
    });
    async function timedInvite(seconds: number) {
      const hash = createHash("sha256").update(randomBytes(32)).digest("hex");
      return rt.tx(
        "routepay_migrator",
        null,
        async (c) => {
          const expiry = (
            await c.query(
              "SELECT clock_timestamp()+($1::integer * interval '1 second') AS expiry",
              [seconds],
            )
          ).rows[0]?.expiry;
          const id = (
            await c.query(
              "INSERT INTO public.organization_invitations(organization_id,recipient_email,role,token_hash,created_by_user_id,created_at,expires_at) VALUES($1,$2,'OPERATOR',$3,$4,$5::timestamptz-interval '72 hours',$5) RETURNING id",
              [orgs.alfa, email("expiry"), hash, users.ownerA, expiry],
            )
          ).rows[0]?.id as string;
          return { id, hash };
        },
        true,
      );
    }
    add("invitations.expired-and-replaced", async () => {
      const expired = await timedInvite(-1);
      await rt.tx("routepay_app", users.expiry, (c) =>
        probe(c, () => accept(c, "expiry", expired.hash), ["22023"]),
      );
      await rt.tx("routepay_app", users.ownerA, async (c) => {
        await issue(c, "expiry"); // Materializes EXPIRED only within this rolled-back transaction.
        assert.equal(
          (
            await c.query(
              "SELECT * FROM public.routepay_list_invitations($1,$2)",
              [orgs.alfa, email("ownerA")],
            )
          ).rows.filter((r) => r.recipient_email === email("expiry")).length,
          1,
        );
      });
      assert.equal((await invitationState(expired.id))?.status, "PENDING"); // Effective expiry is time-based.
      assert.equal(await countMembership("expiry"), 0);
      return {
        codes: ["22023"],
        metrics: { expired: true, rollback: true, memberships: 0 },
      };
    });
    add("invitations.expiration-between-preview-and-accept", async () => {
      // Close the previously expired fixture through the authorized replacement path.
      const replaced = await committedInvite("expiry");
      await rt.tx(
        "routepay_app",
        users.ownerA,
        (c) => revoke(c, replaced.id),
        true,
      );
      const expiring = await timedInvite(3);
      await rt.tx("routepay_app", users.expiry, async (c) => {
        assert.equal(
          (
            await c.query(
              "SELECT * FROM public.routepay_preview_invitation($1,$2)",
              [expiring.hash, email("expiry")],
            )
          ).rows.length,
          1,
        );
      });
      await rt.withClient("routepay_migrator", async (c) => {
        const deadline = Date.now() + 6500;
        let expired = false;
        while (Date.now() < deadline) {
          signal.throwIfAborted();
          expired =
            (
              await c.query(
                "SELECT expires_at<=clock_timestamp() AS expired FROM public.organization_invitations WHERE id=$1",
                [expiring.id],
              )
            ).rows[0]?.expired === true;
          if (expired) break;
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        assert(expired);
      });
      await rt.tx("routepay_app", users.expiry, (c) =>
        probe(c, () => accept(c, "expiry", expiring.hash), ["22023"]),
      );
      assert.equal(await countMembership("expiry"), 0);
      return { codes: ["22023"], metrics: { expired: true, memberships: 0 } };
    });
    add("transactions.rollback-after-membership-insert", async () => {
      const invitation = await committedInvite("rollback");
      const sentinel = new OrganizationError("INVALID_INPUT");
      const identity = (await actor("rollback")).actor;
      let insertedId = "";
      await assert.rejects(
        () =>
          withOrganizationTransaction(
            rt.guard("routepay_app"),
            identity,
            async (c) => {
              await accept(c, "rollback", invitation.hash);
              const membership = (
                await c.query(
                  "SELECT id,organization_id,user_id,role,status FROM public.organization_memberships WHERE organization_id=$1 AND user_id=$2",
                  [orgs.alfa, users.rollback],
                )
              ).rows;
              assert.equal(membership.length, 1);
              insertedId = membership[0]?.id;
              assert.equal(typeof insertedId, "string");
              assert.equal(membership[0]?.user_id, users.rollback);
              assert.equal(membership[0]?.organization_id, orgs.alfa);
              assert.equal(membership[0]?.role, "OPERATOR");
              assert.equal(membership[0]?.status, "ACTIVE");
              // App ACL intentionally prevents reading the invitation table.
              // Exact ACCEPTED state is inspected in the companion owner test.
              await probe(
                c,
                () =>
                  c.query(
                    "SELECT * FROM public.routepay_preview_invitation($1,$2)",
                    [invitation.hash, email("rollback")],
                  ),
                ["22023"],
              );
              throw sentinel;
            },
          ),
        (e) => e === sentinel,
      );
      assert.equal(await countMembership("rollback"), 0);
      await rt.withClient("routepay_migrator", async (c) =>
        assert.equal(
          (
            await c.query(
              "SELECT id FROM public.organization_memberships WHERE id=$1 AND organization_id=$2 AND user_id=$3",
              [insertedId, orgs.alfa, users.rollback],
            )
          ).rows.length,
          0,
        ),
      );
      assert.equal((await invitationState(invitation.id))?.status, "PENDING");
      await rt.tx(
        "routepay_app",
        users.ownerA,
        (c) => revoke(c, invitation.id),
        true,
      );
      return { metrics: { rollback: true, atomic: true, memberships: 0 } };
    });
    add("transactions.rollback-observed-accepted-state", async () => {
      const invitation = await committedInvite("rollback");
      const previous = await invitationState(invitation.id);
      assert.equal(previous?.status, "PENDING");
      assert.equal(previous.accepted_membership_id, null);
      assert.equal(previous.accepted_by_user_id, null);
      const sentinel = new OrganizationError("INVALID_INPUT");
      let inserted = "";
      const identityForRollback = (await actor("rollback")).actor;
      // Companion SQL atomicity test under the existing owner role: no added
      // grants, SET ROLE or bypass of the app session_user check. This does not
      // claim to execute the authenticated acceptance function as migrator.
      await assert.rejects(
        () =>
          withOrganizationTransaction(
            rt.guard("routepay_migrator"),
            identityForRollback,
            async (c) => {
              inserted = (
                await c.query(
                  "INSERT INTO public.organization_memberships(organization_id,user_id,role,status) VALUES($1,$2,'OPERATOR','ACTIVE') RETURNING id",
                  [orgs.alfa, users.rollback],
                )
              ).rows[0]?.id;
              assert.equal(typeof inserted, "string");
              await c.query(
                "UPDATE public.organization_invitations SET status='ACCEPTED',accepted_at=clock_timestamp(),accepted_by_user_id=$2,accepted_membership_id=$3 WHERE id=$1 AND organization_id=$4",
                [invitation.id, users.rollback, inserted, orgs.alfa],
              );
              const member = (
                await c.query(
                  "SELECT id FROM public.organization_memberships WHERE id=$1 AND organization_id=$2 AND user_id=$3",
                  [inserted, orgs.alfa, users.rollback],
                )
              ).rows;
              assert.equal(member.length, 1);
              const row = (
                await c.query(
                  "SELECT status,accepted_membership_id,accepted_by_user_id FROM public.organization_invitations WHERE id=$1 AND organization_id=$2",
                  [invitation.id, orgs.alfa],
                )
              ).rows[0];
              assert.deepEqual(row, {
                status: "ACCEPTED",
                accepted_membership_id: inserted,
                accepted_by_user_id: users.rollback,
              });
              throw sentinel;
            },
          ),
        (error) => error === sentinel,
      );
      assert.equal(await countMembership("rollback"), 0);
      await rt.withClient("routepay_migrator", async (c) =>
        assert.equal(
          (
            await c.query(
              "SELECT id FROM public.organization_memberships WHERE id=$1",
              [inserted],
            )
          ).rows.length,
          0,
        ),
      );
      const restored = await invitationState(invitation.id);
      assert.equal(restored?.status, previous.status);
      assert.equal(
        restored.accepted_membership_id,
        previous.accepted_membership_id,
      );
      assert.equal(restored.accepted_by_user_id, previous.accepted_by_user_id);
      await rt.tx(
        "routepay_app",
        users.ownerA,
        (c) => revoke(c, invitation.id),
        true,
      );
      return { metrics: { rollback: true, atomic: true, memberships: 0 } };
    });
    async function competing(
      firstKind: "accept" | "revoke",
      secondKind: "accept" | "revoke",
      recipient: FixtureUser,
    ) {
      // If expiry left an expired PENDING row, creation safely replaces it.
      const invitation = await committedInvite(recipient);
      const first = await rt.guard("routepay_app").connect();
      const second = await rt.guard("routepay_app").connect();
      let secondCode: FailureCode | undefined;
      try {
        await rt.begin(first);
        await rt.begin(second);
        const p1 = await rt.pid(first),
          p2 = await rt.pid(second);
        assert.notEqual(p1, p2);
        const operation = (client: PoolClient, kind: "accept" | "revoke") =>
          kind === "accept"
            ? accept(client, recipient, invitation.hash)
            : revoke(client, invitation.id);
        await operation(first, firstKind);
        const pending = settle(operation(second, secondKind));
        await rt.waitBlocked(p2, p1);
        await first.query("COMMIT");
        const result = await pending;
        if (secondKind === "revoke" && firstKind === "revoke") {
          assert(result.ok);
          await second.query("COMMIT");
        } else {
          assert(!result.ok);
          secondCode = safeFailureCode(result.error);
          assert.equal(secondCode, "22023");
        }
      } finally {
        await Promise.all([rt.rollback(first), rt.rollback(second)]);
        first.release(true);
        second.release(true);
      }
      const state = await invitationState(invitation.id);
      assert.equal(
        state?.status,
        firstKind === "accept" ? "ACCEPTED" : "REVOKED",
      );
      const count = await countMembership(recipient);
      assert.equal(count, firstKind === "accept" ? 1 : 0);
      return {
        codes: secondCode ? [secondCode] : [],
        metrics: {
          independent: 2,
          blocked: true,
          memberships: count,
          accepted: firstKind === "accept",
          revoked: firstKind === "revoke",
        },
      };
    }
    add("concurrency.double-accept", () =>
      competing("accept", "accept", "raceA"),
    );
    add("concurrency.accept-before-revoke", () =>
      competing("accept", "revoke", "raceB"),
    );
    add("concurrency.revoke-before-accept", () =>
      competing("revoke", "accept", "expiry"),
    );
    add("concurrency.double-revoke", () =>
      competing("revoke", "revoke", "rollback"),
    );
    add("concurrency.lock-timeout", async () => {
      const invitation = await committedInvite("outsider");
      const blocker = await rt.guard("routepay_migrator").connect();
      const waiter = await rt.guard("routepay_app").connect();
      try {
        await rt.begin(blocker);
        await rt.begin(waiter, users.outsider);
        await blocker.query(
          "SELECT id FROM public.organizations WHERE id=$1 FOR UPDATE",
          [orgs.alfa],
        );
        await waiter.query("SET LOCAL lock_timeout='500ms'");
        const pending = settle(accept(waiter, "outsider", invitation.hash));
        await rt.waitBlocked(await rt.pid(waiter), await rt.pid(blocker));
        const outcome = await pending;
        assert(!outcome.ok);
        assert.equal(safeFailureCode(outcome.error), "55P03");
      } finally {
        await Promise.all([rt.rollback(blocker), rt.rollback(waiter)]);
        blocker.release(true);
        waiter.release(true);
      }
      assert.equal(await countMembership("outsider"), 0);
      assert.equal((await invitationState(invitation.id))?.status, "PENDING");
      await rt.tx(
        "routepay_app",
        users.ownerA,
        (c) => revoke(c, invitation.id),
        true,
      );
      return {
        codes: ["55P03"],
        metrics: { blocked: true, rollback: true, memberships: 0 },
      };
    });
    add("concurrency.controlled-deadlock", async () => {
      const first = await rt.guard("routepay_migrator").connect(),
        second = await rt.guard("routepay_migrator").connect();
      try {
        await rt.begin(first);
        await rt.begin(second);
        await first.query(
          "SELECT id FROM public.organizations WHERE id=$1 FOR UPDATE",
          [orgs.alfa],
        );
        await second.query(
          "SELECT id FROM public.organizations WHERE id=$1 FOR UPDATE",
          [orgs.beta],
        );
        const left = settle(
          first.query(
            "SELECT id FROM public.organizations WHERE id=$1 FOR UPDATE",
            [orgs.beta],
          ),
        );
        await rt.waitBlocked(await rt.pid(first), await rt.pid(second));
        const right = settle(
          second.query(
            "SELECT id FROM public.organizations WHERE id=$1 FOR UPDATE",
            [orgs.alfa],
          ),
        );
        const outcomes = await Promise.all([
          left.then(async (v) => {
            await rt.rollback(first);
            return v;
          }),
          right.then(async (v) => {
            await rt.rollback(second);
            return v;
          }),
        ]);
        assert.equal(
          outcomes.filter((v) => !v.ok && safeFailureCode(v.error) === "40P01")
            .length,
          1,
        );
        assert.equal(outcomes.filter((v) => v.ok).length, 1);
      } finally {
        await Promise.all([rt.rollback(first), rt.rollback(second)]);
        first.release(true);
        second.release(true);
      }
      return { codes: ["40P01"], metrics: { independent: 2, rollback: true } };
    });
    add("integrity.last-owner-concurrent", async () => {
      await changeMember("operatorA", "OWNER", "ACTIVE");
      try {
        await checkLastOwnerRace(
          rt,
          orgs.alfa,
          users.ownerA,
          users.operatorA,
          signal,
        );
      } finally {
        if (!signal.aborted) {
          await changeMember("ownerA", "OWNER", "ACTIVE");
          await changeMember("operatorA", "OPERATOR", "ACTIVE");
        }
      }
      return { codes: ["23514"], metrics: { owners: 1, blocked: true } };
    });
    add("pool.same-backend-after-commit-and-rollback", async () => {
      let original = 0;
      for (const [i, label] of (
        ["ownerA", "ownerB", "ownerA"] as const
      ).entries()) {
        const identity = (await actor(label)).actor;
        const work = async (c: PoolClient) => {
          const current = await rt.pid(c);
          if (!original) original = current;
          assert.equal(current, original);
          const row = (
            await c.query("SELECT public.routepay_current_actor() AS actor")
          ).rows[0];
          assert.equal(row?.actor, users[label]);
          if (i === 1) throw new OrganizationError("INVALID_INPUT");
        };
        if (i === 1)
          await assert.rejects(
            () =>
              withOrganizationTransaction(
                rt.guard("routepay_app", true),
                identity,
                work,
              ),
            OrganizationError,
          );
        else
          await withOrganizationTransaction(
            rt.guard("routepay_app", true),
            identity,
            work,
          );
        const checked = await rt.guard("routepay_app", true).connect();
        try {
          assert.equal(await rt.pid(checked), original);
          assert(
            !(
              await checked.query(
                "SELECT current_setting('routepay.user_id',true) AS context",
              )
            ).rows[0]?.context,
          );
        } finally {
          checked.release();
        }
      }
      return { metrics: { sameBackend: true, cleared: true, rollback: true } };
    });
    add("transport.real-connection-loss-rolls-back", async () => {
      const invitation = await committedInvite("fault");
      const ready = Promise.withResolvers<PoolClient>();
      void ready.promise.catch(() => {});
      let observed: FailureCode = "UNEXPECTED";
      let discarded = false;
      const connection = {
        connect: async () => {
          const c = await rt.guard("routepay_app").connect();
          const release = c.release.bind(c);
          c.release = (error?: Error | boolean) => {
            discarded = Boolean(error);
            release(error);
          };
          return c;
        },
      };
      const operation = withOrganizationTransaction(
        connection,
        (await actor("fault")).actor,
        async (c) => {
          await accept(c, "fault", invitation.hash);
          ready.resolve(c);
          try {
            await c.query("SELECT pg_sleep(10)");
          } catch (error) {
            observed = safeFailureCode(error);
            throw error;
          }
        },
      );
      void operation.catch((error) => ready.reject(error));
      const running = await ready.promise;
      try {
        await rt.terminateOwn(running);
        await assert.rejects(
          () => operation,
          (e) => e instanceof OrganizationError && e.code === "UNAVAILABLE",
        );
      } catch (error) {
        rt.expectDisconnect(running);
        await running.end().catch(() => {});
        throw error;
      } finally {
        await operation.catch(() => {});
      }
      assert(discarded);
      assert.equal(await countMembership("fault"), 0);
      assert.equal((await invitationState(invitation.id))?.status, "PENDING");
      await rt.tx(
        "routepay_app",
        users.ownerA,
        (c) => revoke(c, invitation.id),
        true,
      );
      return {
        codes: observed === "UNEXPECTED" ? [] : [observed],
        metrics: { rollback: true, discarded: true, memberships: 0 },
      };
    });
    add("transport.commit-ack-loss-no-retry", async () => {
      const invitation = await committedInvite("uncertain");
      let commitsSent = 0,
        discarded = false;
      const adapter = {
        connect: async () => {
          const c = await rt.guard("routepay_app").connect();
          const query = c.query.bind(c),
            release = c.release.bind(c);
          c.query = (async (sql: string, values?: unknown[]) => {
            const result = await query(sql, values);
            if (sql === "COMMIT") {
              commitsSent++;
              rt.expectDisconnect(c);
              await c.end();
              throw new Error("COMMIT_ACK_SUPPRESSED");
            }
            return result;
          }) as PoolClient["query"];
          c.release = (error?: Error | boolean) => {
            discarded = Boolean(error);
            release(error);
          };
          return c;
        },
      };
      const identity = (await actor("uncertain")).actor;
      await assert.rejects(
        () =>
          withOrganizationTransaction(adapter, identity, (c) =>
            accept(c, "uncertain", invitation.hash),
          ),
        (e) => e instanceof OrganizationError && e.code === "UNAVAILABLE",
      );
      assert.equal(commitsSent, 1);
      assert(discarded);
      assert.equal(await countMembership("uncertain"), 1);
      assert.equal((await invitationState(invitation.id))?.status, "ACCEPTED");
      return {
        metrics: {
          commitsSent: 1,
          ackSuppressed: true,
          discarded: true,
          memberships: 1,
          accepted: true,
        },
      };
    });
  }

  let halted = false;
  try {
    for (const scenario of cases) {
      if (halted || signal.aborted) {
        report.results.push({
          id: scenario.id,
          status: "PENDENTE",
          codes: signal.aborted ? ["INTERRUPTED"] : [],
          metrics: {},
        });
        continue;
      }
      try {
        assert(rt.healthy);
        const evidence = await scenario.work();
        report.results.push({
          id: scenario.id,
          status: "APROVADO",
          codes: evidence?.codes ?? [],
          metrics: evidence?.metrics ?? {},
        });
      } catch (error) {
        halted = true;
        report.results.push({
          id: scenario.id,
          status: "REPROVADO",
          codes: [
            error instanceof assert.AssertionError
              ? "ASSERTION_FAILED"
              : safeFailureCode(error),
          ],
          metrics: {},
        });
      }
    }
  } finally {
    if (fixtureWrites && !signal.aborted)
      try {
        report.leftovers = await rt.withClient(
          "routepay_migrator",
          async (c) => {
            const row = (
              await c.query(
                "SELECT (SELECT count(*)::integer FROM public.auth_users WHERE id=ANY($1::uuid[])) AS users,(SELECT count(*)::integer FROM public.auth_accounts WHERE user_id=ANY($1::uuid[])) AS accounts,(SELECT count(*)::integer FROM public.organizations WHERE id=ANY($2::uuid[])) AS organizations,(SELECT count(*)::integer FROM public.organization_memberships WHERE organization_id=ANY($2::uuid[])) AS memberships,(SELECT count(*)::integer FROM public.organization_invitations WHERE organization_id=ANY($2::uuid[])) AS invitations",
                [Object.values(users), Object.values(orgs)],
              )
            ).rows[0];
            return {
              inspected: true,
              users: Number(row.users),
              accounts: Number(row.accounts),
              organizations: Number(row.organizations),
              memberships: Number(row.memberships),
              invitations: Number(row.invitations),
            };
          },
        );
      } catch {
        halted = true;
      }
    await rt.close();
  }
  for (const result of report.results)
    report.totals[
      result.status === "APROVADO"
        ? "passed"
        : result.status === "REPROVADO"
          ? "failed"
          : "pending"
    ]++;
  report.conclusion =
    !halted && rt.healthy && report.totals.pending === 0
      ? "APROVADA"
      : "BLOQUEADA";
  return validateMemberReport(
    report,
    cases.map((c) => c.id),
  );
}
