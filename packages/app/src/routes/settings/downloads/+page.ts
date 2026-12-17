import { redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";
import { building } from "$app/env";

/** The downloads page moved into the About page (issue #613); keep the ?images= deep link.
 * `url.search` is unavailable while prerendering, the query is only read at runtime. */
export function load({ url }: { url: URL }) {
  redirect(307, resolve("/about") + (building ? "" : url.search));
}
