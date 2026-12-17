import type { DataJSONRecord, DataTree } from "#lib/types.js";
import type { LayoutLoad } from "./$types";
import { dataClient } from "#lib/data/network/data-client.js";
import { osmIndexFile, parseOsmPathSegment } from "@bloknote/common";
import { resolve } from "$app/paths";
import { building } from "$app/env";
import { worldData } from "#lib/data/world-data.js";

export interface LayoutLoadType {
  slug: string;
  currentItem: DataTree;
  additionalData: DataJSONRecord;
  // We can't return this here as during ssr, the promise would be awaited, and we would create big html files.
  // So we fetch it in the component instead.
  // parentChildren: Promise<DataJSONRecord>;
}

export const load: LayoutLoad<LayoutLoadType> = async ({ params, fetch, url }) => {
  const pathSlug = params.slug ?? "";
  const id = building ? null : url.searchParams.get("id");
  const slug = (await getSlugFromId(id)) ?? pathSlug;
  return { slug, ...(await worldData(slug, fetch)) };

  async function getSlugFromId(id: string | null): Promise<string | undefined> {
    if (!id) return undefined;
    const localSlug = dataClient.getLocalSlugByOsmId(id);
    if (localSlug) return localSlug;

    const osm = parseOsmPathSegment(id);
    if (!osm) return undefined;
    const base = resolve("/").replace(/\/$/, "");
    const response = await fetch(`${base}/api/${osmIndexFile(osm.type, osm.id)}`);
    if (!response.ok) return undefined;
    const index: Record<string, string> = await response.json();
    // Route parts (bottom/top points, split via ferrata segments) are not indexed at all: an OSM
    // id never resolves to a part, they are shown by the OSM data of their parent route page.
    return index[osm.id];
  }
};
