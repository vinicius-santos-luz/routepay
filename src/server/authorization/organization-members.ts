import "server-only";
import { getSessionState } from "@/server/auth/session";
import { readAuthEnvironment } from "@/server/auth/environment";
import { getAuthPool } from "@/server/db/pool";
import { memberUseCases } from "@/modules/organizations/application/member-use-cases";
import { OrganizationError } from "@/modules/organizations/domain/errors";
import { PostgresMemberRepository } from "@/modules/organizations/infrastructure/postgres-member-repository";
import { invitationTokens } from "@/modules/organizations/infrastructure/invitation-tokens";

/** Identity/email are exclusively from the validated server session, not browser input.
 * 0003 checks the matching persisted Google account and authorization again.
 */
export function getMemberUseCases() {
  return memberUseCases(
    async () => {
      const state = await getSessionState();
      if (state.status === "unavailable")
        throw new OrganizationError("UNAVAILABLE");
      return state.status === "authenticated" ? state.user : null;
    },
    new PostgresMemberRepository(() =>
      getAuthPool(readAuthEnvironment(process.env).database),
    ),
    invitationTokens,
  );
}
