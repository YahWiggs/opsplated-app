/** Shared by the server and proxy.ts. The cookie only remembers a choice; access is checked again on every request. */

/** Also written out in proxy.ts, whose matcher has to be a plain literal. */
export const VIEW_AS_COOKIE = "opsplated_view_as";
export const VIEW_AS_MAX_AGE = 60 * 60 * 2;
/** Set by proxy.ts on requests that would change something. Never trusted from the browser. */
export const VIEW_AS_WRITE_HEADER = "x-view-as-write";
/** Added to the address after a blocked change, so the banner can say nothing was saved. */
export const VIEW_ONLY_PARAM = "viewonly";

/** Tied to the owner who started it, so the next person to sign in on the same device isn't in someone's view. */
export const viewAsCookie = (viewerId: string, targetId: string) => `${viewerId}:${targetId}`;

export function viewAsTarget(cookie: string | undefined, viewerId: string): string | null {
  const [viewer, target, ...rest] = (cookie ?? "").split(":");
  return viewer === viewerId && target && rest.length === 0 ? target : null;
}

/** The page a blocked change came from, with a flag for the banner. Anything off-site or outside the app goes to `fallback`. */
export function viewOnlyReturn(referer: string | null, host: string | null, fallback: string): string {
  let path = fallback;
  let search = "";
  try {
    const u = new URL(referer ?? "");
    if (u.host === host && u.pathname.startsWith("/l/")) ({ pathname: path, search } = u);
  } catch {
    /* no usable referer */
  }
  const q = new URLSearchParams(search);
  q.set(VIEW_ONLY_PARAM, "1");
  return `${path}?${q}`;
}
