import type { DataJSON } from "@bloknote/common";
import type { OsmFeature } from "osm-api";
import type { SectorStats, StatGradeType } from "@bloknote/osm-climbing";
import type { DiagnosticStatus, GlobalDiagnosticsResult } from "#lib/data/parse/diagnostics.js";

export interface TagFilter {
  key: string;
  /** Empty means that the tag only has to be present */
  value: string;
  /**
   * Comparison operator applied to the tag value (issue #236): `=` and `!=` compare the raw
   * string, `~` is a substring match, and `>`, `>=`, `<`, `<=` compare numerically. Undefined
   * means `=`. Comparisons are handled in SQL by the database worker.
   */
  op?: "!=" | ">=" | "<=" | "=" | ">" | "<" | "~";
}

export interface SearchFilters {
  text: string;
  /** A place matches any of the types. Empty means any type. */
  types: ("route" | "area" | "gym" | "geographic")[];
  /** Grade reference numbers, see getGradeReference */
  gradeMin?: number | undefined;
  gradeMax?: number | undefined;
  /** Styles like sport or trad, matching the `climbing:<style>=yes` tag. A place matches any of them. */
  styles: string[];
  tags: TagFilter[];
  /**
   * OSM refs (like `way-123`) of the elements referenced by the user's ticks, bookmarks, comments
   * and ratings: an element only matches when its ref is in this list. Not persisted: derived
   * from the premade logbook filters (issue #166) at search time, since the records live in the
   * ATProto caches, not in the database.
   */
  mineRefs?: string[];
  /**
   * Filter on `climbing:length` in meters, with a comparison operator (issue #684): the value is
   * always canonical meters, the dialog converts from feet when the user uses imperial units.
   */
  length?: { op: ">=" | "<=" | "="; value: number } | undefined;
  /** Climbing discipline used by chart filters, independent of the map element type. */
  discipline?: StatGradeType;
  /** Only include places within this subtree. The subtree root itself is not included. */
  within?: string;
  /** Only include climbs without a recognized, primary grading reference. */
  ungraded?: boolean;
  /** True for the chart's gym-only filter. */
  gyms?: boolean;
}

export interface TopLevelPoint {
  slug: string;
  name: string | undefined;
  lat: number;
  lon: number;
}

export interface MapElementFeature {
  type: "Feature";
  geometry: {
    type: "Point" | "LineString" | "Polygon";
    coordinates: any;
  };
  properties: {
    slug: string;
    name: string;
    elementType: "route" | "area" | "gym" | "cliff" | "sector" | "other";
    routeStyle?: string;
    grade?: string;
    fillColor: string;
    strokeColor: string;
    href: string;
    /** True when the feature is excluded by the active search filters and faded on the map (issue #215) */
    dimmed?: boolean;
  };
}

export interface MapElementFeatureCollection {
  type: "FeatureCollection";
  features: MapElementFeature[];
}

/** A bounding box in degrees, used by the viewport-scoped map queries (issue #518) */
export interface ViewportBbox {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}

export type DbRequest =
  | { id: number; type: "status"; version: string; lowData?: boolean }
  | { id: number; type: "getTopLevel" }
  | { id: number; type: "getMapElements"; bbox?: ViewportBbox }
  | { id: number; type: "getRouteDots"; bbox?: ViewportBbox }
  | {
      id: number;
      type: "build";
      url: string;
      version: string;
      bytes?: number;
      fallbackUrl?: string;
      lowData?: boolean;
      /** The published incremental changeset (issue #692): applied instead of the full download
       * when the local version matches its `from` */
      changes?: { from: string; url: string; bytes?: number };
    }
  | { id: number; type: "getNode"; slug: string }
  | { id: number; type: "getChildren"; slug: string }
  | { id: number; type: "getSubtreeElements"; slug: string; limit?: number }
  /** Raw image tag values (wikimedia_commons/image[:n]) of every element of a subtree (issue #600) */
  | { id: number; type: "getSubtreeImageTags"; slug: string }
  | { id: number; type: "getDiagnosticsStatus"; slug: string }
  | { id: number; type: "getSubtreeStats"; slug: string }
  | { id: number; type: "getGradeUsage" }
  | { id: number; type: "getElements"; slugs: string[] }
  | { id: number; type: "getOnlyFilterMatch"; filters: SearchFilters }
  /** Looks elements up by OSM references like `way-123456` */
  | { id: number; type: "getOsmRefs"; refs: string[] }
  /** Named elements within a bounding box, used to find replacements for deleted elements */
  | { id: number; type: "getNearbyElements"; lat: number; lon: number; radiusMeters: number }
  /** Area-scoped route name matches for the tick import (issue #154) */
  | { id: number; type: "matchTicks"; queries: { name: string; area?: string | string[] }[] }
  /** Area name matches, to pick a parent when adding a route to OSM from a tick (issue #154) */
  | { id: number; type: "matchAreas"; queries: string[] }
  /** Walks a hierarchical location hint shallowest-first, constraining each segment to the previous match */
  | { id: number; type: "matchAreaChain"; segments: string[] }
  /** Inserts or updates a locally created (not yet pushed) element so it resolves like dataset elements */
  | { id: number; type: "upsertElement"; slug: string; feature: OsmFeature }
  /** World scan of every tagging diagnostic (issue #468) */
  | { id: number; type: "getAllDiagnostics" }
  /** Removes a locally created element from the database (e.g. the creation was undone) */
  | { id: number; type: "deleteElement"; slug: string }
  /**
   * Puts the dataset rows back under every local edit, then applies these pending edits: the
   * database then holds the dataset plus exactly them
   */
  | { id: number; type: "syncLocalEdits"; edits: LocalEdit[] }
  /** Writes pushed edits as the new dataset rows: syncing no longer puts the old rows back */
  | { id: number; type: "acceptLocalEdits"; edits: LocalEdit[] }
  /** Wipes the whole local database: the next load rebuilds it from the static API (issue #369) */
  | { id: number; type: "destroy" }
  | { id: number; type: "filterStart"; searchId: number; filters: SearchFilters; budgetMs: number }
  /** Continues a search that paused after using its time budget */
  | { id: number; type: "filterMore"; searchId: number; budgetMs: number }
  | { id: number; type: "filterCancel"; searchId: number };

export interface OsmRefEntry {
  slug: string;
  data: DataJSON;
}

/** A route inside a matched area, for the tick import (issue #154) */
export interface TickRouteMatch {
  slug: string;
  /** Slug of the area the route belongs to */
  parentSlug: string;
  data: DataJSON;
}

/** A named element candidate for relinking records whose OSM element was deleted or moved */
export interface NearbyCandidate {
  type: "node" | "way" | "relation";
  id: number;
  name?: string;
  latitude?: number;
  longitude?: number;
  grade?: string;
}

export type DbResponse =
  | { id: number; type: "status"; ready: boolean; hasData: boolean; persistent: boolean; opfsUsable: boolean }
  | { id: number; type: "node"; data: DataJSON | undefined }
  | { id: number; type: "children"; data: Record<string, DataJSON> }
  | { id: number; type: "subtreeElements"; data: Record<string, DataJSON>; truncated: boolean }
  | { id: number; type: "subtreeImageTags"; values: string[] }
  | { id: number; type: "diagnosticsStatus"; status: DiagnosticStatus | undefined }
  | { id: number; type: "allDiagnostics"; data: GlobalDiagnosticsResult }
  | {
      id: number;
      type: "subtreeStats";
      data: { stats: SectorStats; children: Record<string, SectorStats> };
    }
  | { id: number; type: "gradeUsage"; data: Record<string, number> }
  | { id: number; type: "elements"; data: Record<string, DataJSON> }
  | { id: number; type: "onlyFilterMatch"; data: { slug: string; feature: DataJSON } | undefined }
  | { id: number; type: "osmRefs"; data: Record<string, OsmRefEntry> }
  | { id: number; type: "nearbyElements"; data: NearbyCandidate[] }
  | { id: number; type: "topLevel"; data: TopLevelPoint[] }
  | { id: number; type: "mapElements"; data: MapElementFeatureCollection }
  /** Route point features of the dataset, optionally scoped to a bbox (logbook heatmap, issue #518) */
  | { id: number; type: "routeDots"; data: MapElementFeatureCollection }
  /** For each query, up to a few route candidates matching by name */
  | { id: number; type: "placeNames"; data: Record<string, { slug: string; data: DataJSON }[]> }
  /** For each query, the route candidates found inside the queried area (aligned with the queries) */
  | { id: number; type: "tickMatches"; data: TickRouteMatch[][] }
  /** For each query, the area candidates matching by name (aligned with the queries) */
  | { id: number; type: "areaMatches"; data: { slug: string; data: DataJSON }[][] }
  /** For each hint segment, its resolved region/area or null when absent (aligned with the segments) */
  | { id: number; type: "areaChain"; chain: ({ slug: string; data: DataJSON } | null)[] }
  | { id: number; type: "elementUpserted" }
  | { id: number; type: "elementDeleted" }
  /** The slugs whose rows changed */
  | { id: number; type: "localEditsSynced"; slugs: string[] }
  | { id: number; type: "destroyed" }
  /** Streamed while a search runs, without being a reply to a request */
  | { type: "matchBatch"; searchId: number; slugs: string[] }
  /** The search used its time budget (`exhausted` false) or has no more results */
  | { id: number; type: "matchPause"; exhausted: boolean }
  | { id: number; type: "progress"; loaded: number; total: number | undefined; phase?: "download" | "parsing" }
  | { id: number; type: "error"; message: string };

/** A pending edit for the local database: [slug, final feature or null when deleted, `type-id` of the edited element] */
export type LocalEdit = [string, OsmFeature | null, string];
