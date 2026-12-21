import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { parseInvitationToken } from "../domain/invitations";
import type { InvitationTokenService } from "../application/member-repository";

export const invitationTokens: InvitationTokenService = {
  issue() {
    const token = randomBytes(32).toString("base64url");
    return { token, hash: this.hash(token) };
  },
  hash(token) {
    return createHash("sha256")
      .update(parseInvitationToken(token), "ascii")
      .digest("hex");
  },
};
