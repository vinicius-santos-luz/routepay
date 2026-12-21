import "server-only";
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import type { EmailProofSecrets } from "../application/email-proof-contracts";
import { parseInvitationToken } from "../domain/invitations";
import { parseEmailProofCode } from "../domain/email-proof";

/** 256-bit opaque codes, NOT short numeric OTPs. No environment or credential reads. */
export const emailProofSecrets: EmailProofSecrets = {
  issue: () => randomBytes(32).toString("base64url"),
  id: () => randomUUID(),
  invitationHash(token) {
    return createHash("sha256")
      .update(parseInvitationToken(token), "ascii")
      .digest("hex");
  },
  derive(code, binding) {
    const material = JSON.stringify([
      "RoutePay/email-proof/v1",
      binding.purpose,
      binding.userId,
      binding.sessionId,
      binding.accountId,
      binding.googleSub,
      binding.identityVersion,
      binding.organizationId,
      binding.invitationId,
      binding.recipientEmail,
      parseEmailProofCode(code),
    ]);
    return createHash("sha256").update(material, "utf8").digest("hex");
  },
  matches(storedDigest, candidateDigest) {
    if (
      !/^[0-9a-f]{64}$/.test(storedDigest) ||
      !/^[0-9a-f]{64}$/.test(candidateDigest)
    )
      return false;
    return timingSafeEqual(
      Buffer.from(storedDigest, "hex"),
      Buffer.from(candidateDigest, "hex"),
    );
  },
};
