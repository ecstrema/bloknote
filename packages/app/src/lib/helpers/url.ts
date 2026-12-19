import { page } from "$app/state";
import { resolve } from "$app/paths";


/**
 * The URL currently shown in the address bar. Shallow gotos (`goto(url, { shallow: true })`,
 * used to sync `?id=`, `?tab=` or `?q=` without reloading) only update `page.shallow.url`,
 * not `page.url`: reading `page.url` directly sees a stale query param (issues #197 and #212).
 * Use this helper everywhere URL-derived state is read outside of a real navigation.
 */
export function getBrowserUrl(): URL {
  return (page.shallow?.url ?? page.url) as URL;
}

/** The production instance that serves the built app (issues #270 and #487): printed QR codes and
 * the dev-only prod-link button point here, since the dev server is never reachable from paper.
 * The production site is served at the domain root, while the dev server runs under /bloknote —
 * that prefix is stripped so development paths link to the right production page. */
const PRODUCTION_ORIGIN = "https://bloknote.org";
const DEV_BASE = "/bloknote";

/** The production URL of an app path (base-prefixed in development, root-relative in production) */
export function productionUrl(path: string): string {
  const unprefixed =
    path === DEV_BASE || path.startsWith(`${DEV_BASE}/`) ? path.slice(DEV_BASE.length) || "/" : path;
  return `${PRODUCTION_ORIGIN}${unprefixed}`;
}

/** Link to a climb's world page: the resolved slug when the local database knows the ref,
 * otherwise a bare `?id=` link that the target page resolves on open */
export function worldRefHref(resolved: { slug: string } | undefined, ref: string): string {
  return resolved
    ? resolve("/world/[...slug]", { slug: resolved.slug })
    : `${resolve("/world/[...slug]", { slug: "" })}?id=${ref}`;
}


