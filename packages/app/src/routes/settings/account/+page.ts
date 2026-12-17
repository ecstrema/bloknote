import { redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import { building } from "$app/env";

/**
 * The accounts moved into the settings page (issue #613). This route must keep existing: the
 * Atmosphere OAuth callback redirects back to it (it is registered in
 * static/client-metadata.json), and the query that completes the sign-in must be preserved.
 * `url.search` is unavailable while prerendering, the query is only read at runtime (hydrated
 * loads run in the browser), where the callback's query is forwarded.
 */
export function load({ url }: { url: URL }) {
  redirect(307, resolve("/settings") + (building ? "" : url.search));
}
