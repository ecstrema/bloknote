import { redirect } from "@sveltejs/kit";
import { resolve } from "$app/paths";

/** The downloads page moved into the About page (issue #613); keep the ?images= deep link */
export function load({ url }: { url: URL }) {
  redirect(307, resolve("/about") + url.search);
}
