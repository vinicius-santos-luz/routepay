"use server";

import { revalidatePath } from "next/cache";
import { getMemberUseCases } from "@/server/authorization/organization-members";
import { OrganizationError } from "../domain/errors";
import { parseOrganizationId } from "../domain/organization";
import type { InvitationPreview } from "../application/member-repository";

export interface MemberActionState {
  error: string | null;
  success?: string;
  token?: string;
  preview?: InvitationPreview;
  organizationId?: string;
  warning?: string;
}
function field(form: FormData, name: string): FormDataEntryValue {
  const entries = form.getAll(name);
  if (entries.length !== 1 || typeof entries[0] !== "string")
    throw new OrganizationError("INVALID_INPUT");
  return entries[0];
}
function failure(error: unknown): MemberActionState {
  return {
    error:
      error instanceof OrganizationError
        ? error.message
        : new OrganizationError("UNAVAILABLE").message,
  };
}
/** Called only after the use case confirms success. Never changes that outcome. */
function refreshAfterSuccess(id: string): Pick<MemberActionState, "warning"> {
  let failed = false;
  for (const path of [
    `/dashboard/organizations/${id}/members`,
    "/dashboard/organizations",
  ]) {
    try {
      revalidatePath(path);
    } catch {
      failed = true;
    }
  }
  return failed
    ? {
        warning:
          "Operação concluída. Não foi possível atualizar a listagem automaticamente; atualize-a manualmente.",
      }
    : {};
}

export async function createInvitationAction(
  _previous: MemberActionState,
  form: FormData,
): Promise<MemberActionState> {
  let id: string;
  let token: string;
  try {
    id = parseOrganizationId(field(form, "organizationId"));
    const result = await getMemberUseCases().createInvitation(
      id,
      field(form, "email"),
      field(form, "role"),
    );
    token = result.token;
  } catch (error) {
    return failure(error);
  }
  // No token or driver detail is logged, including when invalidation fails.
  return { error: null, token, ...refreshAfterSuccess(id) };
}
export async function revokeInvitationAction(
  _previous: MemberActionState,
  form: FormData,
): Promise<MemberActionState> {
  let id: string;
  try {
    if (field(form, "confirm") !== "yes")
      throw new OrganizationError("INVALID_INPUT");
    id = parseOrganizationId(field(form, "organizationId"));
    await getMemberUseCases().revokeInvitation(id, field(form, "invitationId"));
  } catch (error) {
    return failure(error);
  }
  return {
    error: null,
    success: "Convite revogado.",
    ...refreshAfterSuccess(id),
  };
}
export async function previewInvitationAction(
  _previous: MemberActionState,
  form: FormData,
): Promise<MemberActionState> {
  try {
    return {
      error: null,
      preview: await getMemberUseCases().previewInvitation(
        field(form, "token"),
      ),
    };
  } catch (error) {
    return failure(error);
  }
}
export async function acceptInvitationAction(
  _previous: MemberActionState,
  _form: FormData,
): Promise<MemberActionState> {
  // Independent guard: direct action calls never reach composition, SQL or cache.
  void _previous;
  void _form;
  return failure(new OrganizationError("INVITATION_ACCEPTANCE_BLOCKED"));
}
