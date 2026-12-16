import { redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";

/**
 * The accounts moved into the settings page (issue #613). This route must keep existing: the
 * Atmosphere OAuth callback redirects back to it (it is registered in
 * static/client-metadata.json), and the query that completes the sign-in must be preserved.
 */
export function load({ url }: { url: URL }) {
  redirect(307, resolve("/settings") + url.search);
}
