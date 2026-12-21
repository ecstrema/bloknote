// Browser-safe part of the world climbing places: no node imports. The boundary editor of the app
// runs this query itself on the deployed site.
import type { OsmFeature } from "osm-api";

/**
 * Lightweight version of the climbing data, for the whole world. It only contains the places
 * (crags, areas, boulders, gyms), not the routes, and only a representative point for each.
 * This is what the boundary editor (packages/app/src/routes/edit-map) uses to decide how to
 * split the world into regions.
 */
export type ClimbingPointKind = "crag" | "area" | "boulder" | "gym" | "other";

export interface ClimbingPoint {
  /** `n123`, `w123` or `r123` */
  id: string;
  lon: number;
  lat: number;
  kind: ClimbingPointKind;
  name?: string;
}

export interface WorldClimbingPoints {
  /** ISO date of the OSM data */
  timestamp: string;
  points: ClimbingPoint[];
}

// Overpass only answers once the whole query has run, which can take several minutes. It may
// refuse the query when it is busy ("Dispatcher_Client::request_read_and_idx::timeout"): then
// retry later.
/**
 * The output statements of the climbing query over its `.all` set, shared with the diff
 * re-fetches: every element comes with its center, except the via ferrata ways, which come with
 * their geometry so they are placed at their start point (issue #712).
 */
export const WORLD_CLIMBING_OUTPUT =
  '(way.all["highway"="via_ferrata"];way.all["climbing"="via_ferrata"];)->.ferratas;(.all; - .ferratas;);out center meta;.ferratas out geom meta;';

/**
 * Worldwide climbing query, kept current with the OSM replication diffs. Tag regexes make Overpass
 * queries extremely slow (issue #421): every `climbing=*` value is downloaded instead, and
 * {@link matchesWorldClimbingQuery} filters the relevant ones locally.
 */
export const WORLD_CLIMBING_QUERY = `
[out:json][timeout:600];
(
  nwr["sport"="climbing"];
  nwr["climbing"];
  nwr["highway"="via_ferrata"];
)->.all;
${WORLD_CLIMBING_OUTPUT}`;

/**
 * Predicate matching the tags of the climbing elements kept after the download: it filters the
 * wide result of WORLD_CLIMBING_QUERY (issue #421) and selects the created/modified elements of
 * the OSM replication diffs (issue #416). Keep in sync with the query.
 */
export function matchesWorldClimbingQuery(tags: Record<string, string>): boolean {
  return (
    tags.sport === "climbing" ||
    /^(area|crag|boulder|route_bottom|bolt|route_top|route|abseil_route|via_ferrata)(;.*)?$/.test(
      tags.climbing ?? "",
    ) ||
    tags.highway === "via_ferrata"
  );
}

const PLACE_CLIMBING_RE = /^(area|crag|boulder)(;.*)?$/;
const ROUTE_CLIMBING_RE = /^(route|bolt|abseil|toprope|drytooling|via_ferrata)/;

/**
 * Playground climbing walls are playground equipment, not climbing destinations: they clutter the
 * directory, its stats, and the diagnostics (issues #258, #262). A dedicated `playground` tag
 * (e.g. `playground=climbingwall`) or a `leisure=playground` tag marks them. Real gyms keep
 * `leisure=pitch` / `sports_centre` tags, which cannot be skipped yet (issue #262).
 */
function isPlaygroundClimbing(tags: Record<string, string>): boolean {
  return tags.playground !== undefined || tags.leisure === "playground";
}

function isPlaceFeature(tags: Record<string, string>): boolean {
  if (!tags.climbing) return true;
  if (PLACE_CLIMBING_RE.test(tags.climbing)) return true;
  return !ROUTE_CLIMBING_RE.test(tags.climbing);
}

function getKind(tags: Record<string, string>): ClimbingPointKind {
  switch (tags.climbing) {
    case "crag":
      return "crag";
    case "area":
      return "area";
    case "boulder":
      return "boulder";
  }
  if (tags.type === "site") return "area";
  // leisure=pitch climbing pitches (often kids playground boulders) are not gyms (issue #480)
  if (
    (tags.leisure === "sports_centre" || tags.leisure === "sports_hall" || tags.leisure === "fitness_centre") &&
    tags.sport === "climbing"
  ) {
    return "gym";
  }
  return "other";
}

function toClimbingPoint(el: OsmFeature): ClimbingPoint | undefined {
  // @ts-ignore `center` is added by `out center`, `geometry` by `out geom` (via ferratas, issue #712)
  const coordinates: { lat: number; lon: number } | undefined = el.type === "node" ? el : (el.center ?? el.geometry?.[0]);
  if (!coordinates) return;

  const tags = (el.tags ?? {}) as Record<string, string>;
  if (!isPlaceFeature(tags) || isPlaygroundClimbing(tags)) return;

  return {
    id: `${el.type[0]}${el.id}`,
    lon: coordinates.lon,
    lat: coordinates.lat,
    kind: getKind(tags),
    name: tags.name || tags.official_name || undefined,
  };
}

/** Converts the Overpass result of WORLD_CLIMBING_QUERY */
export function parseWorldClimbingPoints(data: any): WorldClimbingPoints {
  // The query downloads every `climbing=*` value (issue #421): keep the climbing places only
  const points = (data.elements as OsmFeature[])
    .filter((el) => matchesWorldClimbingQuery((el.tags ?? {}) as Record<string, string>))
    .map(toClimbingPoint)
    .filter((p) => p !== undefined);
  return { timestamp: data.osm3s?.timestamp_osm_base ?? "", points };
}
