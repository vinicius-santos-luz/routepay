import { parseInvitationToken } from "../domain/invitations";

/** Fragments are never sent to the server. Scrub even malformed fragments.
 * No token is stored in history state, cookies, URLs sent by fetch or storage.
 */
export function takeInvitationFragment(
  location: { hash: string; pathname: string },
  history: { replaceState(data: unknown, unused: string, url: string): void },
): string | null {
  const fragment = location.hash;
  if (!fragment) return null;
  try {
    history.replaceState(null, "", location.pathname);
    const fields = new URLSearchParams(fragment.slice(1));
    if ([...fields.keys()].length !== 1 || fields.getAll("token").length !== 1)
      return null;
    return parseInvitationToken(fields.get("token"));
  } catch {
    return null;
  }
}

export interface InvitationFragmentSource {
  location: { hash: string; pathname: string };
  history: { replaceState(data: unknown, unused: string, url: string): void };
  addEventListener(type: "hashchange", listener: (event: Event) => void): void;
  removeEventListener(
    type: "hashchange",
    listener: (event: Event) => void,
  ): void;
}

/** Initial hydration and same-document navigation. replaceState does not emit
 * hashchange. Effect replay with an already scrubbed URL preserves the token
 * held by that same page instance (React Strict Mode).
 */
export function watchInvitationFragments(
  source: InvitationFragmentSource,
  receive: (token: string | null) => void,
) {
  let disposed = false;
  const capture = (event?: Event) => {
    if (disposed) return;
    // Native hashchange events are queued. Do not let an older event consume
    // the current fragment, or clear a newer token after we scrub its URL.
    if (event && "newURL" in event && typeof event.newURL === "string") {
      try {
        if (new URL(event.newURL).hash !== source.location.hash) return;
      } catch {
        return;
      }
    }
    receive(takeInvitationFragment(source.location, source.history));
  };
  source.addEventListener("hashchange", capture);
  if (source.location.hash) capture();
  return () => {
    disposed = true;
    source.removeEventListener("hashchange", capture);
  };
}
