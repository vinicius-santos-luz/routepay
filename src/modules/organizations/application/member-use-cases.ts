import { MemberActor, type MemberIdentityReader } from "./member-access";
import type {
  InvitationTokenService,
  MemberRepository,
} from "./member-repository";
import { OrganizationError } from "../domain/errors";
import {
  normalizeInvitationEmail,
  parseInvitationRole,
  parseInvitationToken,
} from "../domain/invitations";
import { parseOrganizationId, parseUuid } from "../domain/organization";

export function memberUseCases(
  readIdentity: MemberIdentityReader,
  repository: MemberRepository,
  tokens: InvitationTokenService,
) {
  async function execute<T>(
    work: (actor: MemberActor) => Promise<T>,
  ): Promise<T> {
    const actor = await MemberActor.fromSession(readIdentity);
    try {
      return await work(actor);
    } catch (error) {
      if (error instanceof OrganizationError) throw error;
      throw new OrganizationError("UNAVAILABLE");
    }
  }
  return {
    listMembers: (id: unknown) =>
      execute((actor) =>
        repository.listMembers(actor, parseOrganizationId(id)),
      ),
    createInvitation: (id: unknown, email: unknown, role: unknown) =>
      execute(async (actor) => {
        const organizationId = parseOrganizationId(id);
        const recipient = normalizeInvitationEmail(email);
        const intendedRole = parseInvitationRole(role);
        const issued = tokens.issue();
        const invitation = await repository.createInvitation(
          actor,
          organizationId,
          recipient,
          intendedRole,
          issued.hash,
        );
        // The raw token is returned only on this creation response, after COMMIT.
        return { invitation, token: issued.token };
      }),
    listInvitations: (id: unknown) =>
      execute((actor) =>
        repository.listInvitations(actor, parseOrganizationId(id)),
      ),
    revokeInvitation: (id: unknown, invitationId: unknown) =>
      execute((actor) =>
        repository.revokeInvitation(
          actor,
          parseOrganizationId(id),
          parseUuid(invitationId),
        ),
      ),
    previewInvitation: (token: unknown) =>
      execute((actor) =>
        repository.previewInvitation(
          actor,
          tokens.hash(parseInvitationToken(token)),
        ),
      ),
    acceptInvitation: (token: unknown) =>
      execute(async (): Promise<never> => {
        parseInvitationToken(token);
        // No runtime switch or client proof can replace current mailbox ownership.
        // Keep the offline proof foundation separate until its SQL adapter is reviewed.
        throw new OrganizationError("INVITATION_ACCEPTANCE_BLOCKED");
      }),
  };
}
