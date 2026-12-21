import type { MemberActor } from "./member-access";
import type {
  MembershipRole,
  MembershipStatus,
  OrganizationId,
} from "../domain/organization";

export interface MemberSummary {
  id: string;
  name: string;
  role: MembershipRole;
  status: MembershipStatus;
  version: string;
}
export interface InvitationSummary {
  id: string;
  organizationId: OrganizationId;
  recipientEmail: string;
  role: MembershipRole;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
}
export interface InvitationPreview {
  organizationId: OrganizationId;
  organizationName: string;
  role: MembershipRole;
  expiresAt: string;
}
export interface MemberRepository {
  listMembers(actor: MemberActor, id: OrganizationId): Promise<MemberSummary[]>;
  createInvitation(
    actor: MemberActor,
    id: OrganizationId,
    email: string,
    role: MembershipRole,
    hash: string,
  ): Promise<InvitationSummary>;
  listInvitations(
    actor: MemberActor,
    id: OrganizationId,
  ): Promise<InvitationSummary[]>;
  revokeInvitation(
    actor: MemberActor,
    id: OrganizationId,
    invitationId: string,
  ): Promise<void>;
  previewInvitation(
    actor: MemberActor,
    hash: string,
  ): Promise<InvitationPreview>;
  acceptInvitation(actor: MemberActor, hash: string): Promise<OrganizationId>;
}

export interface InvitationTokenService {
  issue(): { token: string; hash: string };
  hash(token: string): string;
}
