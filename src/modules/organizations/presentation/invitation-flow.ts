import { OrganizationError } from "../domain/errors";
import type { InvitationPreview } from "../application/member-repository";
import type { MemberActionState } from "./member-actions";

export interface InvitationFlowSnapshot {
  readonly revision: number;
  readonly hasToken: boolean;
  readonly pending: "preview" | "accept" | null;
  readonly preview: InvitationPreview | null;
  readonly organizationId: string | null;
  readonly error: string | null;
  readonly warning: string | null;
}
const empty: InvitationFlowSnapshot = {
  revision: 0,
  hasToken: false,
  pending: null,
  preview: null,
  organizationId: null,
  error: null,
  warning: null,
};

/** Per-page volatile state. Tokens never enter snapshots, history state or storage.
 * Invalidating a generation ignores late responses; it CANNOT cancel a server POST.
 */
export function createInvitationFlow(actions: {
  preview(token: string): Promise<MemberActionState>;
  accept(token: string): Promise<MemberActionState>;
}) {
  let token: string | null = null;
  let generation = 0;
  let active = false;
  let snapshot = empty;
  const listeners = new Set<() => void>();
  function publish(next: InvitationFlowSnapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
  }
  async function run(kind: "preview" | "accept", confirmed = false) {
    if (
      !active ||
      !token ||
      snapshot.pending ||
      (kind === "accept" && (!confirmed || !snapshot.preview))
    )
      return;
    const requestGeneration = generation;
    const requestToken = token;
    publish({ ...snapshot, pending: kind, error: null, warning: null });
    let result: MemberActionState;
    try {
      result = await actions[kind](requestToken);
    } catch {
      result = { error: new OrganizationError("UNAVAILABLE").message };
    }
    if (!active || generation !== requestGeneration) return;
    if (
      !result ||
      result.error ||
      (kind === "preview" ? !result.preview : !result.organizationId)
    ) {
      publish({
        ...snapshot,
        pending: null,
        error: result?.error || new OrganizationError("UNAVAILABLE").message,
      });
      return;
    }
    if (kind === "preview") {
      publish({ ...snapshot, pending: null, preview: result.preview ?? null });
    } else {
      token = null;
      publish({
        ...empty,
        revision: snapshot.revision,
        organizationId: result.organizationId ?? null,
        warning: result.warning ?? null,
      });
    }
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    getServerSnapshot: () => empty,
    resume() {
      active = true;
    },
    pause() {
      active = false;
      generation++;
      publish({ ...snapshot, pending: null });
    },
    replaceToken(next: string | null) {
      generation++;
      token = next;
      publish({ ...empty, revision: generation, hasToken: next !== null });
    },
    preview: () => run("preview"),
    accept: (confirmed: boolean) => run("accept", confirmed),
  };
}
