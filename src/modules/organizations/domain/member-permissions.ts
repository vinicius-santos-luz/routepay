import { OrganizationError } from "./errors";
import type {
  MembershipRole,
  Organization,
  OrganizationMembership,
} from "./organization";
import { membershipRoles } from "./organization";
import { assertOrganizationPermission } from "./permissions";

export const memberActions = [
  "LIST_MEMBERS",
  "CREATE_INVITATION",
  "LIST_INVITATIONS",
  "REVOKE_INVITATION",
] as const;
export type MemberAction = (typeof memberActions)[number];

export function assertMemberPermission(
  actorId: string,
  organization: Organization,
  membership: OrganizationMembership | null,
  action: MemberAction,
  invitation?: { role: MembershipRole; createdBy: string },
) {
  assertOrganizationPermission(
    actorId,
    organization,
    membership,
    "LIST_MEMBERS",
  );
  if (
    organization.status !== "ACTIVE" ||
    !membership ||
    !memberActions.includes(action)
  ) {
    throw new OrganizationError("ACCESS_DENIED");
  }
  if (action === "LIST_MEMBERS") return;
  if (membership.role === "OPERATOR")
    throw new OrganizationError("ACCESS_DENIED");
  if (action === "LIST_INVITATIONS") return;
  if (!invitation || !membershipRoles.includes(invitation.role))
    throw new OrganizationError("ACCESS_DENIED");
  if (membership.role === "OWNER") return;
  if (
    membership.role === "ADMIN" &&
    invitation.role === "OPERATOR" &&
    (action === "CREATE_INVITATION" || invitation.createdBy === actorId)
  )
    return;
  throw new OrganizationError("ACCESS_DENIED");
}
