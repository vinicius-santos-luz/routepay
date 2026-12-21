import "server-only";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  assertMemberActor,
  type MemberActor,
} from "../application/member-access";
import type {
  InvitationPreview,
  InvitationSummary,
  MemberRepository,
  MemberSummary,
} from "../application/member-repository";
import { OrganizationError } from "../domain/errors";
import {
  normalizeInvitationEmail,
  parseInvitationRole,
} from "../domain/invitations";
import {
  membershipStatuses,
  parseOrganizationId,
  parseOrganizationName,
  parseUuid,
  type MembershipRole,
  type OrganizationId,
} from "../domain/organization";
import { withOrganizationTransaction } from "@/server/db/organization-transaction";

function timestamp(value: unknown) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()))
    throw new OrganizationError("UNAVAILABLE");
  return value.toISOString();
}
function invitationRow(
  row: QueryResultRow,
  organizationId: OrganizationId,
): InvitationSummary {
  if (parseOrganizationId(row.organization_id) !== organizationId)
    throw new OrganizationError("ACCESS_DENIED");
  return {
    id: parseUuid(row.id),
    organizationId,
    recipientEmail: normalizeInvitationEmail(row.recipient_email),
    role: parseInvitationRole(row.role),
    createdBy: parseUuid(row.created_by_user_id),
    createdAt: timestamp(row.created_at),
    expiresAt: timestamp(row.expires_at),
  };
}

export class PostgresMemberRepository implements MemberRepository {
  constructor(private readonly pool: () => Pick<Pool, "connect">) {}
  private run<T>(
    actor: MemberActor,
    work: (client: PoolClient) => Promise<T>,
    mode: "admin" | "create" | "recipient" = "admin",
  ) {
    assertMemberActor(actor);
    return withOrganizationTransaction(
      this.pool(),
      actor.actor,
      async (client) => {
        try {
          return await work(client);
        } catch (error) {
          if (error instanceof OrganizationError) throw error;
          const code =
            error && typeof error === "object" && "code" in error
              ? error.code
              : undefined;
          if (
            mode === "recipient" &&
            ["22023", "42501", "23505"].includes(code as string)
          )
            throw new OrganizationError("INVITATION_UNAVAILABLE");
          if (code === "42501") throw new OrganizationError("ACCESS_DENIED");
          if (code === "22023") throw new OrganizationError("INVALID_INPUT");
          if (code === "23505" && mode === "create")
            throw new OrganizationError("INVITATION_CONFLICT");
          throw error;
        }
      },
    );
  }
  listMembers(actor: MemberActor, id: OrganizationId) {
    return this.run(actor, async (client) => {
      const result = await client.query(
        "SELECT * FROM public.routepay_list_members($1::uuid, $2::text)",
        [parseOrganizationId(id), actor.email],
      );
      return result.rows.map((row): MemberSummary => {
        if (
          typeof row.name !== "string" ||
          !membershipStatuses.includes(row.status) ||
          typeof row.version !== "string" ||
          !/^[1-9]\d*$/.test(row.version)
        )
          throw new OrganizationError("UNAVAILABLE");
        return {
          id: parseUuid(row.id),
          name: [...row.name].slice(0, 120).join(""),
          role: parseInvitationRole(row.role),
          status: row.status,
          version: row.version,
        };
      });
    });
  }
  createInvitation(
    actor: MemberActor,
    id: OrganizationId,
    email: string,
    role: MembershipRole,
    hash: string,
  ) {
    return this.run(
      actor,
      async (client) => {
        const result = await client.query(
          "SELECT public.routepay_create_invitation($1::uuid, $2::text, $3::text, $4::text, $5::text) AS id",
          [
            parseOrganizationId(id),
            actor.email,
            normalizeInvitationEmail(email),
            parseInvitationRole(role),
            hash,
          ],
        );
        const invitationId = parseUuid(result.rows[0]?.id);
        // Read minimal authorized projection in the same transaction. Never SELECT * on the table.
        const list = await client.query(
          "SELECT * FROM public.routepay_list_invitations($1::uuid, $2::text) WHERE id = $3::uuid",
          [id, actor.email, invitationId],
        );
        if (!list.rows[0]) throw new OrganizationError("UNAVAILABLE");
        const invitation = invitationRow(list.rows[0], id);
        if (
          invitation.id !== invitationId ||
          invitation.recipientEmail !== email ||
          invitation.role !== role ||
          invitation.createdBy !== actor.actor.userId
        )
          throw new OrganizationError("UNAVAILABLE");
        return invitation;
      },
      "create",
    );
  }
  listInvitations(actor: MemberActor, id: OrganizationId) {
    return this.run(actor, async (client) => {
      const result = await client.query(
        "SELECT * FROM public.routepay_list_invitations($1::uuid, $2::text)",
        [parseOrganizationId(id), actor.email],
      );
      return result.rows.map((row) => invitationRow(row, id));
    });
  }
  revokeInvitation(
    actor: MemberActor,
    id: OrganizationId,
    invitationId: string,
  ) {
    return this.run(actor, async (client) => {
      await client.query(
        "SELECT public.routepay_revoke_invitation($1::uuid, $2::text, $3::uuid)",
        [parseOrganizationId(id), actor.email, parseUuid(invitationId)],
      );
    });
  }
  previewInvitation(actor: MemberActor, hash: string) {
    return this.run(
      actor,
      async (client) => {
        const result = await client.query(
          "SELECT * FROM public.routepay_preview_invitation($1::text, $2::text)",
          [hash, actor.email],
        );
        const row = result.rows[0];
        if (!row) throw new OrganizationError("INVITATION_UNAVAILABLE");
        return {
          organizationId: parseOrganizationId(row.organization_id),
          organizationName: parseOrganizationName(row.organization_name),
          role: parseInvitationRole(row.role),
          expiresAt: timestamp(row.expires_at),
        } satisfies InvitationPreview;
      },
      "recipient",
    );
  }
  acceptInvitation(actor: MemberActor, hash: string) {
    return this.run(
      actor,
      async (client) => {
        const result = await client.query(
          "SELECT public.routepay_accept_invitation($1::text, $2::text) AS id",
          [hash, actor.email],
        );
        return parseOrganizationId(result.rows[0]?.id);
      },
      "recipient",
    );
  }
}
