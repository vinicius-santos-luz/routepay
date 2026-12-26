import { OrganizationActor, assertOrganizationActor } from "./access";
import { OrganizationError } from "../domain/errors";
import { normalizeInvitationEmail } from "../domain/invitations";

export type MemberIdentityReader = () => Promise<{
  id: string;
  email: string;
  emailVerified: boolean;
} | null>;

/** Server-created capability. The repository additionally requires a Google account
 * and rechecks persisted email/verification. Never construct from form identity.
 */
export class MemberActor {
  private constructor(
    readonly actor: OrganizationActor,
    readonly email: string,
  ) {}
  static async fromSession(reader: MemberIdentityReader) {
    let identity;
    try {
      identity = await reader();
    } catch {
      throw new OrganizationError("UNAVAILABLE");
    }
    if (!identity || identity.emailVerified !== true)
      throw new OrganizationError("UNAUTHENTICATED");
    const actor = await OrganizationActor.fromSession(async () => ({
      id: identity.id,
    }));
    return new MemberActor(actor, normalizeInvitationEmail(identity.email));
  }
}

export function assertMemberActor(actor: MemberActor) {
  if (!(actor instanceof MemberActor))
    throw new OrganizationError("UNAUTHENTICATED");
  assertOrganizationActor(actor.actor);
  if (normalizeInvitationEmail(actor.email) !== actor.email)
    throw new OrganizationError("UNAUTHENTICATED");
}
