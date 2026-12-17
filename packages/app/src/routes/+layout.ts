// since there's no dynamic data here, we can prerender
// it so that it gets served as a static asset in production
export const prerender = true;

import { error } from "@sveltejs/kit";
import { dataClient } from "#lib/data/network/data-client.js";
import { osmIndexFile, parseOsmPathSegment } from "@bloknote/common";
import { building } from "$app/env";
import { loadLocale } from "wuchale/load-utils";
import { loadRegionNames } from "#lib/data/region-names.js";
import { worldData } from "#lib/data/world-data.js";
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

// The pages are prerendered in English, the language of the user is loaded once hydrated
export const load: LayoutLoad<LayoutLoadType> = async ({ fetch, url, route, params }) => {
  await Promise.all([loadLocale("en"), loadRegionNames("en")]);

  if (route.id !== "/world/[...slug]") {
    // The shell pages outside of the map stand on the world root (issue #497)
    return { slug: "", currentItem: worldRoot, additionalData: {} };
  }
  const pathSlug = params.slug ?? "";
  const id = building ? null : url.searchParams.get("id");
  const slug = (await getSlugFromId(id, url, fetch)) ?? pathSlug;
  return { ...(await worldData(slug, fetch)), slug };
};


async function getSlugFromId(
  id: string | null,
  url: URL,
  fetch: typeof globalThis.fetch,
): Promise<string | undefined> {
  if (!id) return undefined;
  const localSlug = dataClient.getLocalSlugByOsmId(id);
  if (localSlug) return localSlug;

  const osm = parseOsmPathSegment(id);
  if (!osm) return undefined;
  // The api base is the part of the url before the /world prefix (resolve() is relative in loads)
  const origin = url.pathname.indexOf("/world/");
  const base = origin === -1 ? "" : url.pathname.slice(0, origin);
  const response = await fetch(`${url.origin}${base}/api/${osmIndexFile(osm.type, osm.id)}`);
  if (!response.ok) return undefined;
  const index: Record<string, string> = await response.json();
  // Route parts (bottom/top points, split via ferrata segments) are not indexed at all: an OSM
  // id never resolves to a part, they are shown by the OSM data of their parent route page.
  return index[osm.id];
}

