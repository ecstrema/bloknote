export type BasicOsmType = "node" | "way" | "relation";
export type OsmIdentifier = `${BasicOsmType}:${number}`;

/** Whether two OSM relation members reference the same element with the same role. */
export function sameRelationMember(
  a: { type: string; ref: number; role: string },
  b: { type: string; ref: number; role: string },
): boolean {
  return a.type === b.type && a.ref === b.ref && a.role === b.role;
}

export function getStaticIdentifier(type: BasicOsmType, id: number): OsmIdentifier {
  return `${type}:${id}`;
}

/** Returns the timestamp encoded in a TID-keyed AT-URI, if its record key is a valid TID. */
export function getAtUriRecordCreatedAt(uri: string): string | undefined {
  const parts = uri.split("/");
  const [scheme, separator, authority, collection, rkey] = parts;
  if (
    parts.length !== 5 ||
    scheme !== "at:" ||
    separator !== "" ||
    !authority ||
    !collection ||
    !rkey ||
    !/^[2-7][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(rkey)
  ) {
    return undefined;
  }

  const alphabet = "234567abcdefghijklmnopqrstuvwxyz";
  let tid = 0n;
  for (const char of rkey) {
    tid = tid * 32n + BigInt(alphabet.indexOf(char));
  }

  const timestampMs = Number((tid >> 10n) / 1000n);
  const date = new Date(timestampMs);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}


/** The OSM feature referenced by an `id` query value like `relation-123`, if any. */
export function parseOsmPathSegment(segment: string): { type: BasicOsmType; id: number } | undefined {
  const match = /^(node|way|relation)-(\d+)$/.exec(segment);
  if (!match) return undefined;
  return { type: match[1] as BasicOsmType, id: parseInt(match[2]!) };
}

/** Index files are sharded so that the app downloads only a small part of them. */
export const OSM_INDEX_BUCKETS = 1024;

export function osmIndexFile(type: BasicOsmType, id: number): string {
  return `osm-index/${type}-${id % OSM_INDEX_BUCKETS}.json`;
}

/**
 * Depth in slug segments of the deepest data.json and children.json of the static API: the nodes
 * below live in the subtree.json of their ancestor at this depth (SUBTREE_DEPTH in
 * crates/data-gen/src/static_api.rs).
 */
export const SUBTREE_DEPTH = 4;

/** For a node below SUBTREE_DEPTH: the ancestor holding its subtree.json, and its slug relative to it */
export function subtreeLocation(slug: string): { ancestor: string; relative: string } | undefined {
  const segments = slug.split("/");
  if (!slug || segments.length <= SUBTREE_DEPTH) return undefined;
  return { ancestor: segments.slice(0, SUBTREE_DEPTH).join("/"), relative: segments.slice(SUBTREE_DEPTH).join("/") };
}

/**
 * The data.json or children.json content of a node, read from the subtree.json of its ancestor
 * (relative slug -> node data). Children are the entries one segment deeper, keyed by full slug.
 */
export function readSubtree<T>(
  subtree: Record<string, T>,
  { ancestor, relative }: { ancestor: string; relative: string },
  file: "data.json" | "children.json",
): T | Record<string, T> | undefined {
  if (file === "data.json") return subtree[relative];
  if (!(relative in subtree)) return undefined;
  const prefix = `${relative}/`;
  const children: Record<string, T> = {};
  for (const [key, value] of Object.entries(subtree)) {
    if (key.startsWith(prefix) && !key.includes("/", prefix.length)) children[`${ancestor}/${key}`] = value;
  }
  return children;
}

/** Earth radius in meters, used by {@link haversineMeters} */
const EARTH_RADIUS_M = 6_371_000;
const DEG2RAD = Math.PI / 180;

/**
 * Great-circle distance in meters between two points, via the Haversine formula.
 * The `asin` form was benchmarked ~1.8x faster than the equivalent `atan2` form in V8/JSC.
 */
export function haversineMeters(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const dLat = (b.lat - a.lat) * DEG2RAD;
  const dLon = (b.lon - a.lon) * DEG2RAD;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * DEG2RAD) * Math.cos(b.lat * DEG2RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}
