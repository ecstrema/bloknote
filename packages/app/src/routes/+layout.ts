// since there's no dynamic data here, we can prerender
// it so that it gets served as a static asset in production
export const prerender = true;

import { error } from "@sveltejs/kit";
import { browser, building } from "$app/env";
import { loadLocale } from "wuchale/load-utils";
import { loadRegionNames } from "#lib/data/region-names.js";
import { worldData } from "#lib/data/world-data.js";
import { findSlugByOsmId } from "#lib/data/osm-index.js";
import "../locales/main.loader.svelte.js";
import type { DataJSONRecord, DataTree } from "#lib/types.js";
import type { LayoutLoad } from "./$types";

export interface LayoutLoadType {
  /** The world slug, empty outside of the world pages (issue #497) */
  slug: string;
  currentItem: DataTree;
  additionalData: DataJSONRecord;
}

/** The tree the shell stands on when not on a world page (issue #497) */
const worldRoot: DataTree = {
  feature: { type: "geographic", name: "World" },
  children: {},
  childrenFetched: true,
};

// The pages are prerendered in English, the language of the user is loaded once hydrated.
// `loadLocale` commits the locale it loads (issue #707): the server must commit English to
// prerender it, but a client commit (this load re-runs on every navigation and prefetch)
// would revert the locale the user picked, so the client commits English only on its first load,
// before `initLocale` runs: without it English visitors had no runtime and every client-rendered
// string was blank.
let clientCommitted = false;
export const load: LayoutLoad<LayoutLoadType> = async ({ fetch, url, route, params }) => {
  const commit = !browser || !clientCommitted;
  clientCommitted = browser;
  await Promise.all([loadLocale("en", commit), loadRegionNames("en")]);

  if (route.id !== "/world/[...slug]") {
    // The shell pages outside of the map stand on the world root (issue #497)
    return { slug: "", currentItem: worldRoot, additionalData: {} };
  }
  const pathSlug = params.slug ?? "";
  const id = building ? null : url.searchParams.get("id");
  const slug = (await findSlugByOsmId(id, fetch, url)) ?? pathSlug;
  return { ...(await worldData(slug, fetch)), slug };
};

