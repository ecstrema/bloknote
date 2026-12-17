import { osmIndexFile, parseOsmPathSegment } from "@bloknote/common";
import { dataClient } from "./network/data-client.js";

/**
 * Current slug of the OSM feature referenced by an `id` query value like `node-123`, if it still
 * exists. Local creations resolve first, then the sharded OSM index of the static API. Shared by
 * the root layout (deep links with `?id=`) and the world error page (moved or deleted pages).
 */
export async function findSlugByOsmId(
  id: string | null | undefined,
  fetch: typeof globalThis.fetch,
  /** A URL-like object: load functions get a full URL, `page.url` is a readonly variant */
  url: { origin: string; pathname: string },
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
