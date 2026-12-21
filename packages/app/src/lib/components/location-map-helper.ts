import { resolve } from "$app/paths";
import type { OsmFeature } from "osm-api";
import type { MapElementFeature } from "#lib/data/db/types.js";
import { extractRouteStyle, FEATURE_COLORS, ROUTE_STYLE_COLORS, ROUTE_STYLE_LABELS } from "@bloknote/osm-climbing";
import { getCoordinates, getGrade } from "@bloknote/osm-climbing";
import { getColorFromGrade } from "#lib/data/network/grade.js";
import type { LayerSpecification } from "#lib/maplibre.js";
import type { Map as MapLibreMap } from "maplibre-gl";

import { getParentSlug } from "#lib/helpers/slug.js";
import { EDIT_HANDLES } from "#components/edit-handles.js";

export const VECTOR_STYLE = "https://tiles.openfreemap.org/styles/liberty";

/**
 * Checkmark icon drawn on a canvas for the symbol layer of the sent routes (issue #567), the same
 * raw RGBA shape the cluster pies use. Attempts draw the check with a dashed line (issue #567).
 */
export function sentCheckImage(dashed: boolean): { width: number; height: number; data: Uint8Array } {
  const size = 14;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const check = () => {
    ctx.beginPath();
    ctx.moveTo(3, 8);
    ctx.lineTo(6, 11);
    ctx.lineTo(11, 4);
    ctx.stroke();
  };
  // A white halo keeps the check readable on any dot color
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#ffffff";
  check();
  ctx.lineWidth = 2;
  ctx.setLineDash(dashed ? [2.5, 2] : []);
  ctx.strokeStyle = dashed ? "#64748b" : "#16a34a";
  check();
  return { width: size, height: size, data: new Uint8Array(ctx.getImageData(0, 0, size, size).data.buffer) };
}

/**
 * Cliffs (issue #55) are only downloaded and drawn when the user zooms deep into the region of
 * the selected crag: there are too many of them to show worldwide. Two zoom levels of margin
 * before they disappear keep the surroundings visible while editing (issue #536). The cliffs
 * travel as PMTiles vector tiles (issue #616): the tiles are fetched at zoom 14+ through range
 * requests, and the map overzooms above.
 */
export const CLIFFS_MIN_ZOOM = 14;

/** Whether a feature is drawn as a clustered point marker (routes, empty areas/sectors, gyms) */
export function isClusteredElement(feature: MapElementFeature): boolean {
  const type = feature.properties.elementType;
  return feature.geometry.type === "Point" && (type === "route" || type === "area" || type === "gym");
}

export function partitionMapElements(features: Iterable<MapElementFeature>): {
  clustered: MapElementFeature[];
  other: MapElementFeature[];
} {
  const clustered: MapElementFeature[] = [];
  const other: MapElementFeature[] = [];
  for (const feature of features) {
    (isClusteredElement(feature) ? clustered : other).push(feature);
  }
  return { clustered, other };
}

/** Resolves referenced node objects in the explicit order stored on an OSM way. */
export function orderedWayCoordinates(
  way: Extract<OsmFeature, { type: "way" }>,
  features: OsmFeature[],
): [number, number][] {
  const nodes = new Map(
    features
      .filter((feature) => feature.type === "node")
      .map((node) => [node.id, [node.lon, node.lat] as [number, number]]),
  );
  return (way.nodes ?? []).flatMap((id) => (nodes.has(id) ? [nodes.get(id)!] : []));
}

/** Deepest common ancestor of the slugs: the place all the clustered elements live in */
export function deepestCommonParent(slugs: string[]): string | undefined {
  const segments = slugs[0]!.split("/");
  for (const slug of slugs.slice(1)) {
    const parts = slug.split("/");
    while (segments.length > 0 && !segments.every((segment, index) => segment === parts[index])) segments.pop();
  }
  return segments.length > 0 ? segments.join("/") : undefined;
}

/** Parses the "lon,lat;lon,lat;…" geometry of a cliff way tile property (issue #616) */
export function parseCliffTileGeometry(value: string | undefined): [number, number][] | undefined {
  if (!value) return undefined;
  const coordinates = value.split(";").map((pair) => {
    const [lon, lat] = pair.split(",");
    return [Number(lon), Number(lat)] as [number, number];
  });
  const valid =
    coordinates.length > 1 && coordinates.every(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat));
  return valid ? coordinates : undefined;
}

/** Parses the "id,id,…" node ids of a cliff way tile property (issue #616) */
export function parseCliffTileNodes(value: string | undefined): number[] | undefined {
  if (!value) return undefined;
  const ids = value
    .split(",")
    .map(Number)
    .filter((id) => Number.isInteger(id) && id !== 0);
  return ids.length > 1 ? ids : undefined;
}

export function featureToMapElement(
  slug: string,
  feature: OsmFeature,
  fallbackCoords?: { lat: number; lon: number },
): MapElementFeature | undefined {
  const coords = getCoordinates(feature) ?? fallbackCoords;
  if (!coords) return undefined;
  const { lat, lon } = coords;

  const tags = feature.tags ?? {};
  const isCliff = tags.natural === "cliff";
  // Ways mapped as lines are routes too (issue #280): they cluster and fade like route points,
  // and their line geometry is drawn separately by the map (see the way-line layer)
  const isRoute =
    (feature.type === "node" || feature.type === "way") &&
    (tags.climbing === "route_bottom" ||
      tags.climbing === "route" ||
      tags.climbing === "route_top" ||
      tags.climbing === "route_start" ||
      tags.climbing === "abseil_route" ||
      tags.climbing === "toprope" ||
      tags.climbing === "drytooling" ||
      (tags.climbing !== "area" &&
        tags.climbing !== "crag" &&
        (tags["climbing:sport"] || tags["climbing:boulder"] || tags["climbing:trad"] || tags["climbing:grade"])));

  let elementType: MapElementFeature["properties"]["elementType"] = isCliff
    ? "cliff"
    : isRoute
      ? "route"
      : // leisure=pitch climbing pitches are not gyms (issue #480): they fall back to the area marker
        tags.sport === "climbing" &&
          (tags.leisure === "sports_centre" ||
            tags.leisure === "sports_hall" ||
            tags.leisure === "fitness_centre" ||
            tags.leisure === "sport_centre")
        ? "gym"
        : "area";

  let fillColor = "#94a3b8";
  let strokeColor = "#ffffff";
  let routeStyle: string | undefined;
  let gradeStr: string | undefined;

  if (isCliff) {
    // Cliff ways carry their full path when the pipeline injected it (issue #441); without it a
    // short placeholder segment is drawn through the representative point
    const geometry = (feature as { geometry?: { lon: number; lat: number }[] }).geometry;
    const coordinates =
      feature.type === "way" && geometry && geometry.length > 1
        ? geometry.map((p) => [p.lon, p.lat] as [number, number])
        : [
            [lon - 0.00015, lat],
            [lon + 0.00015, lat],
          ];
    return {
      type: "Feature",
      geometry: { type: "LineString", coordinates },
      properties: {
        slug,
        name: tags.name ?? "Cliff",
        elementType: "cliff",
        fillColor: "transparent",
        strokeColor: FEATURE_COLORS.cliff.fill,
        href: resolve("/world/[...slug]", { slug }),
      },
    };
  }

  if (elementType === "route") {
    routeStyle = extractRouteStyle(tags);
    strokeColor = ROUTE_STYLE_COLORS[routeStyle] ?? "#64748b";
    const gradeObj = getGrade(tags)?.v;
    if (gradeObj) {
      gradeStr = gradeObj.v;
      if (gradeObj.scale !== "unknown") {
        fillColor = getColorFromGrade(gradeObj.v, gradeObj.scale);
      }
    }
  } else if (elementType === "area") {
    fillColor = FEATURE_COLORS.area.fill;
    strokeColor = FEATURE_COLORS.area.stroke;
  } else if (elementType === "gym") {
    fillColor = FEATURE_COLORS.gym.fill;
    strokeColor = FEATURE_COLORS.gym.stroke;
  }

  const parentSlug = getParentSlug(slug) ?? "";
  const href =
    feature.id < 0
      ? `${resolve("/world/[...slug]", { slug: parentSlug })}?id=${feature.type}-${feature.id}`
      : resolve("/world/[...slug]", { slug });

  return {
    type: "Feature",
    geometry: { type: "Point", coordinates: [lon, lat] },
    properties: {
      slug,
      name: tags.name ?? "Unnamed",
      elementType,
      routeStyle,
      grade: gradeStr,
      fillColor,
      strokeColor,
      href,
    },
  };
}

/**
 * Non-selection layers per elementType, used by the legend visibility toggles (issue #173).
 * Selection highlights stay visible regardless of the toggles.
 */
const ELEMENT_TYPE_LAYERS: Record<string, string[]> = {
  route: ["routes", "route-labels", "clusters", "cluster-count"],
  area: ["areas"],
  gym: ["gyms"],
  cliff: [
    "cliffs",
    "cliff-points",
    "cliff-ways",
    "cliff-ways-detached",
    "cliff-way-labels",
    "cliff-labels",
    "cliff-areas",
    "cliff-edit-nodes",
    "cliff-tile-points",
    "cliff-tile-ways",
    "cliff-tile-ways-detached",
    "cliff-tile-way-labels",
  ],
  sector: ["sectors-fill", "sectors-label"],
};

// -------------------------------------------------------------------------------------------
// Cliff drawing and selection (issue #473): the in-progress line/polygon being drawn with
// clicks, and the highlighted line of the selected cliff way being edited.
// -------------------------------------------------------------------------------------------

export const DRAWING_LAYERS: LayerSpecification[] = [
  {
    id: "drawing-line",
    type: "line",
    source: "drawing",
    filter: ["==", ["geometry-type"], "LineString"],
    paint: {
      "line-color": "#16a34a",
      "line-width": 2.5,
      "line-dasharray": [2, 2],
    },
  },
  {
    id: "drawing-points",
    type: "circle",
    source: "drawing",
    filter: ["==", ["geometry-type"], "Point"],
    paint: {
      "circle-radius": 4.5,
      "circle-color": "#16a34a",
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1.5,
    },
  },
  {
    id: "cliff-selected-line",
    type: "line",
    source: "cliff-selected",
    paint: {
      "line-color": "#2563eb",
      "line-width": 4,
    },
  },
];

// -------------------------------------------------------------------------------------------
// Cluster pies (issue #396): marker clusters render as a pie chart of the climb types they
// contain. The per-type counts are aggregated by the clusterer itself (clusterProperties on
// the route-clusters source), and the map draws one canvas icon per rendered cluster.
// -------------------------------------------------------------------------------------------

/** Pie segments in draw order, with the cluster property carrying their aggregated count */
export const CLUSTER_SEGMENTS: { key: string; property: string; label: string; color: string }[] = [
  { key: "boulder", property: "nBoulder", label: "Boulder", color: ROUTE_STYLE_COLORS.boulder! },
  { key: "gym", property: "nGym", label: "Gyms", color: FEATURE_COLORS.gym.fill },
  { key: "ice", property: "nIce", label: "Ice & mixed", color: ROUTE_STYLE_COLORS.ice! },
  { key: "aid", property: "nAid", label: "Aid", color: ROUTE_STYLE_COLORS.aid! },
  { key: "trad", property: "nTrad", label: "Trad", color: ROUTE_STYLE_COLORS.trad! },
  { key: "sport", property: "nSport", label: "Sport", color: ROUTE_STYLE_COLORS.sport! },
  { key: "other", property: "nOther", label: "Other routes", color: ROUTE_STYLE_COLORS.other! },
  { key: "area", property: "nArea", label: "Crags", color: FEATURE_COLORS.area.fill },
];

/** MapLibre expression matching clustered routes of the given styles */
function routeStyleIs(...styles: string[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return [
    "all",
    ["==", ["get", "elementType"], "route"],
    ["any", ...styles.map((s) => ["==", ["get", "routeStyle"], s] as any)],
  ] as any;
}

/**
 * Per-type counts aggregated into every cluster feature by the clusterer (issue #396).
 * The expression is evaluated per feature and summed across the clustered points.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const CLUSTER_COUNT_PROPERTIES: Record<string, any> = {
  nBoulder: ["+", ["case", routeStyleIs("boulder"), 1, 0]],
  nGym: ["+", ["case", ["==", ["get", "elementType"], "gym"], 1, 0]],
  nIce: ["+", ["case", routeStyleIs("ice", "mixed", "dry"), 1, 0]],
  nAid: ["+", ["case", routeStyleIs("aid"), 1, 0]],
  nTrad: ["+", ["case", routeStyleIs("trad"), 1, 0]],
  nSport: ["+", ["case", routeStyleIs("sport"), 1, 0]],
  nOther: ["+", ["case", routeStyleIs("toprope", "deepwater", "viaferrata"), 1, 0]],
  nArea: ["+", ["case", ["==", ["get", "elementType"], "area"], 1, 0]],
};

/** Reads the aggregated type counts of a rendered cluster feature */
export function clusterPieCounts(props: Record<string, unknown>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const segment of CLUSTER_SEGMENTS) counts[segment.key] = Number(props[segment.property] ?? 0);
  return counts;
}

const PIE_IMAGE_SIZE = 64;
export const PIE_PIXEL_RATIO = 2;

/** Draws the pie chart of a cluster as a MapLibre image (RGBA), with a white ring (issue #396) */
export function clusterPieImage(
  counts: Record<string, number>,
): { width: number; height: number; data: Uint8Array } | undefined {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total <= 0 || typeof document === "undefined") return undefined;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = PIE_IMAGE_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  const center = PIE_IMAGE_SIZE / 2;
  const radius = center - 3;
  ctx.beginPath();
  ctx.arc(center, center, radius + 2, 0, 2 * Math.PI);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  let angle = -Math.PI / 2;
  for (const segment of CLUSTER_SEGMENTS) {
    const count = counts[segment.key] ?? 0;
    if (!count) continue;
    const next = angle + (count / total) * 2 * Math.PI;
    ctx.beginPath();
    ctx.moveTo(center, center);
    ctx.arc(center, center, radius, angle, next);
    ctx.closePath();
    ctx.fillStyle = segment.color;
    ctx.fill();
    angle = next;
  }
  const { data } = ctx.getImageData(0, 0, PIE_IMAGE_SIZE, PIE_IMAGE_SIZE);
  return { width: PIE_IMAGE_SIZE, height: PIE_IMAGE_SIZE, data: new Uint8Array(data.buffer) };
}

/**
 * Shows or hides every non-selection layer of the given element types on the map.
 * Passing "all" (or an empty hidden set) restores the original filters.
 */
export function applyElementTypeVisibility(map: MapLibreMap, hiddenTypes: ReadonlySet<string>) {
  for (const [elementType, layerIds] of Object.entries(ELEMENT_TYPE_LAYERS)) {
    for (const layerId of layerIds) {
      if (!map.getLayer(layerId)) continue;
      const layer = CLIMBING_LAYERS.find((l) => l.id === layerId) as
        | (LayerSpecification & { filter?: unknown })
        | undefined;
      const base = layer?.filter;
      if (!base) continue;
      map.setFilter(
        layerId,
        hiddenTypes.has(elementType)
          ? ["all", base as any, ["!=", ["get", "elementType"], elementType]]
          : (base as any),
      );
    }
  }
}

export function formatPopupHtml(props: MapElementFeature["properties"]): string {
  const title = props.name || "Unnamed";
  let badge = "";
  if (props.elementType === "route") {
    const gradeText = props.grade ? ` · ${props.grade}` : "";
    const styleText = props.routeStyle ? `${ROUTE_STYLE_LABELS[props.routeStyle] ?? props.routeStyle} route` : "Route";
    badge = `${styleText}${gradeText}`;
  } else if (props.elementType === "cliff") {
    badge = "Cliff";
  } else if (props.elementType === "area") {
    badge = "Area / Crag";
  } else if (props.elementType === "sector") {
    badge = "Sector";
  } else if (props.elementType === "gym") {
    badge = "Gym";
  }

  return `<div class="font-semibold text-xs">${title}</div>${badge ? `<div class="text-[11px] opacity-80">${badge}</div>` : ""}`;
}

function escapeHtmlText(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

/** The popup of a parking clicked on the base map, offering to attach it to the open place (issue #651) */
export function parkingPopupHtml(parkingName: string | undefined, place: string): string {
  const name = parkingName ? escapeHtmlText(parkingName) : "Parking";
  return (
    `<div class="font-semibold text-xs">${name}</div>` +
    `<button type="button" data-attach-parking class="mt-1.5 rounded-md border px-2 py-1 text-xs hover:bg-accent">` +
    `Attach to ${escapeHtmlText(place)} for navigation</button>`
  );
}

/** Popup of a cliff point of the `cliff-points` layer (issue #55) */
export function cliffPopupHtml(props: { ref?: string; name?: string; pending?: boolean }): string {
  const ref = props.ref ?? "";
  const osmType = ref.startsWith("n") ? "node" : ref.startsWith("w") ? "way" : "relation";
  const name = props.name ? escapeHtmlText(props.name) : "Unnamed cliff";
  const link = `https://www.openstreetmap.org/${osmType}/${ref.slice(1)}`;
  const pending = props.pending ? ' · <span style="color:#d97706">pending edit</span>' : "";
  return (
    `<div class="font-semibold text-xs">${name}</div>` +
    `<div class="text-[11px] opacity-80">Cliff · <a href="${link}" target="_blank" rel="noopener noreferrer">${ref}</a>${pending}</div>`
  );
}

/**
 * Opacity expression fading features flagged `dimmed` by the active search filters (issue #215).
 * Features without the flag render at full opacity. The `boolean` coercion is required: MapLibre
 * v6 rejects a raw `get` as a `case` condition.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const DIMMED_OPACITY = ["case", ["boolean", ["get", "dimmed"], false], 0.2, 1] as any;

/** Text font of every label layer: the only stack the style host (OpenFreeMap) serves. The
 * MapLibre default stack (Open Sans/Arial Unicode) 404s every glyph range there, and the labels
 * fall back to locally rendered glyphs. */
const LABEL_FONT = ["Noto Sans Regular"];

/** Fragments of MapLibre layer definitions shared by several layers of the style */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SharedLayerStyle = Record<string, any>;

/** Style shared by the labels drawn along cliff lines (issue #246) */
const CLIFF_LINE_LABEL_STYLE: SharedLayerStyle = {
  layout: {
    "symbol-placement": "line",
    "text-font": LABEL_FONT,
    "text-field": ["get", "name"],
    "text-size": 10,
    "text-offset": [0, -0.6],
    "text-optional": true,
    "text-allow-overlap": false,
  },
  paint: {
    "text-color": "#78350f",
    "text-halo-color": "#ffffff",
    "text-halo-width": 1.5,
    "text-opacity": DIMMED_OPACITY,
  },
};

/** Paint shared by every clustered circle layer (areas, gyms, routes) */
const CLUSTER_CIRCLE_PAINT: SharedLayerStyle = {
  "circle-radius": ["interpolate", ["linear"], ["zoom"], 4, 3, 9, 5, 14, 7],
  "circle-color": ["get", "fillColor"],
  "circle-stroke-color": ["get", "strokeColor"],
  "circle-stroke-width": 1.5,
  "circle-opacity": DIMMED_OPACITY,
  "circle-stroke-opacity": DIMMED_OPACITY,
};

/** Paint shared by the selection rings drawn around the open place */
const SELECTED_RING_PAINT: SharedLayerStyle = {
  "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 6, 12, 9, 15, 12, 18, 15],
  "circle-color": "transparent",
  "circle-stroke-color": "#2563eb",
  "circle-stroke-width": 2.5,
};

export const TILE_CLIFF_LAYERS: LayerSpecification[] = [
  {
    // Untouched cliff points straight from the worldwide PMTiles archive (issue #616): the tiles
    // carry the OSM state at the data build, pending edits are drawn by the GeoJSON sources above
    id: "cliff-tile-points",
    type: "circle",
    source: "cliff-tiles",
    "source-layer": "cliffs",
    minzoom: CLIFFS_MIN_ZOOM,
    filter: ["all", ["==", ["geometry-type"], "Point"], ["!", ["has", "nodes"]]],
    paint: {
      "circle-radius": 5,
      "circle-color": "#78350f",
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1.5,
    },
  },
  {
    // Untouched cliff ways of the archive, drawn as lines (issue #246). Attached ways (the
    // members of a climbing area of the open place) draw solid; the filter is maintained at
    // runtime together with the pending-edit hiding (issue #572)
    id: "cliff-tile-ways",
    type: "line",
    source: "cliff-tiles",
    "source-layer": "cliffs",
    minzoom: CLIFFS_MIN_ZOOM,
    filter: ["all", ["==", ["geometry-type"], "LineString"], ["!=", ["get", "detached"], true]],
    paint: {
      "line-color": "#78350f",
      "line-width": 2.5,
      "line-opacity": DIMMED_OPACITY,
    },
  },
  {
    // Cliff ways that are no member of a climbing area of the open place: dashed (issue #572)
    id: "cliff-tile-ways-detached",
    type: "line",
    source: "cliff-tiles",
    "source-layer": "cliffs",
    minzoom: CLIFFS_MIN_ZOOM,
    filter: ["all", ["==", ["geometry-type"], "LineString"], ["==", ["get", "detached"], true]],
    paint: {
      "line-color": "#78350f",
      "line-width": 2.5,
      "line-dasharray": [2, 2],
      "line-opacity": DIMMED_OPACITY,
    },
  },
  {
    // Names of the untouched cliff ways, placed along the line (issue #246)
    id: "cliff-tile-way-labels",
    type: "symbol",
    source: "cliff-tiles",
    "source-layer": "cliffs",
    minzoom: 15,
    filter: ["==", ["geometry-type"], "LineString"],
    layout: {
      "symbol-placement": "line",
      "text-font": LABEL_FONT,
      "text-field": ["get", "name"],
      "text-size": 10,
      "text-offset": [0, -0.6],
      "text-optional": true,
      "text-allow-overlap": false,
    },
    paint: {
      "text-color": "#78350f",
      "text-halo-color": "#ffffff",
      "text-halo-width": 1.5,
      "text-opacity": DIMMED_OPACITY,
    },
  },
];

export const CLIMBING_LAYERS: LayerSpecification[] = [
  {
    // Areas/crags with children (issue #444): a borderless, semi transparent fill enclosing all
    // the children, so nested areas stack while the map stays visible underneath. The fill is
    // clickable (issue #535): it selects the area, while clicks hitting a child still select
    // the child first (the fill is matched last in the interactive layers).
    id: "sectors-fill",
    type: "fill",
    source: "climbing-elements",
    minzoom: 11,
    filter: ["all", ["==", ["get", "elementType"], "sector"], ["==", ["geometry-type"], "Polygon"]],
    paint: {
      "fill-color": ["get", "fillColor"],
      "fill-opacity": ["case", ["boolean", ["get", "dimmed"], false], 0.06, 0.3],
    },
  },
  {
    id: "sectors-label",
    type: "symbol",
    source: "climbing-elements",
    minzoom: 11,
    filter: ["==", ["get", "elementType"], "sector"],
    layout: {
      // No symbol-placement: point placement puts the name at the polygon centroid (issue #444)
      "text-font": LABEL_FONT,
      "text-field": ["get", "name"],
      "text-size": 11,
      "text-offset": [0, -0.6],
      "text-allow-overlap": false,
      "text-ignore-placement": false,
    },
    paint: {
      "text-color": "#475569",
      "text-halo-color": "#ffffff",
      "text-halo-width": 1.5,
      "text-opacity": DIMMED_OPACITY,
    },
  },
  {
    id: "selected-sector",
    type: "line",
    source: "climbing-elements",
    filter: ["all", ["==", ["get", "elementType"], "sector"], ["==", ["get", "slug"], ""]],
    paint: {
      "line-color": "#2563eb",
      "line-width": 3,
    },
  },
  {
    id: "selected-sector-label",
    type: "symbol",
    source: "climbing-elements",
    filter: ["all", ["==", ["get", "elementType"], "sector"], ["==", ["get", "slug"], ""]],
    layout: {
      "text-font": LABEL_FONT,
      "text-field": ["get", "name"],
      "text-size": 12,
      "text-offset": [0, -0.6],
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
    paint: {
      "text-color": "#1d4ed8",
      "text-halo-color": "#ffffff",
      "text-halo-width": 2,
    },
  },
  {
    id: "selected-cliff",
    type: "line",
    source: "climbing-elements",
    filter: ["all", ["==", ["get", "elementType"], "cliff"], ["==", ["get", "slug"], ""]],
    paint: {
      "line-color": "#2563eb",
      "line-width": 3.5,
    },
  },
  {
    id: "selected-cliff-label",
    type: "symbol",
    source: "climbing-elements",
    filter: ["all", ["==", ["get", "elementType"], "cliff"], ["==", ["get", "slug"], ""]],
    layout: {
      "symbol-placement": "line",
      "text-font": LABEL_FONT,
      "text-field": ["get", "name"],
      "text-size": 12,
      "text-offset": [0, -0.6],
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
    paint: {
      "text-color": "#1d4ed8",
      "text-halo-color": "#ffffff",
      "text-halo-width": 2,
    },
  },
  {
    id: "cliffs",
    type: "line",
    source: "climbing-elements",
    filter: ["==", ["get", "elementType"], "cliff"],
    paint: {
      "line-color": "#78350f",
      "line-width": 2.5,
      "line-opacity": DIMMED_OPACITY,
    },
  },
  {
    // Cliff points of the region of the selected crag, loaded on demand at high zoom (issue #55)
    id: "cliff-points",
    type: "circle",
    source: "cliff-points",
    minzoom: CLIFFS_MIN_ZOOM,
    filter: ["all", ["==", ["get", "elementType"], "cliff"], ["==", ["geometry-type"], "Point"]],
    paint: {
      "circle-radius": ["case", ["get", "created"], 6, 5],
      "circle-color": ["case", ["get", "created"], "#16a34a", "#78350f"],
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1.5,
    },
  },
  {
    // Cliff ways of the region of the selected crag, drawn as lines with their real geometry
    // (issue #246). Shares the cliff-points source, whose features are Point or LineString.
    id: "cliff-ways",
    type: "line",
    source: "cliff-points",
    minzoom: CLIFFS_MIN_ZOOM,
    filter: [
      "all",
      ["==", ["get", "elementType"], "cliff"],
      ["==", ["geometry-type"], "LineString"],
      ["!=", ["get", "detached"], true],
    ],
    paint: {
      "line-color": ["case", ["get", "created"], "#16a34a", "#78350f"],
      "line-width": 2.5,
      "line-opacity": DIMMED_OPACITY,
    },
  },
  {
    // Cliff ways that are no member of a climbing area of the open place: dashed (issue #572)
    id: "cliff-ways-detached",
    type: "line",
    source: "cliff-points",
    minzoom: CLIFFS_MIN_ZOOM,
    filter: [
      "all",
      ["==", ["get", "elementType"], "cliff"],
      ["==", ["geometry-type"], "LineString"],
      ["==", ["get", "detached"], true],
    ],
    paint: {
      "line-color": "#78350f",
      "line-width": 2.5,
      "line-dasharray": [2, 2],
      "line-opacity": DIMMED_OPACITY,
    },
  },
  {
    // Boulder polygons drawn from cliff way features (issue #473): filled like the rock they are
    id: "cliff-areas",
    type: "fill",
    source: "cliff-points",
    minzoom: CLIFFS_MIN_ZOOM,
    filter: ["all", ["==", ["get", "elementType"], "cliff"], ["==", ["geometry-type"], "Polygon"]],
    paint: {
      "fill-color": "#78350f",
      "fill-opacity": 0.25,
    },
  },
  {
    // Names of the cliff ways, placed along the line (issue #246)
    id: "cliff-way-labels",
    type: "symbol",
    source: "cliff-points",
    minzoom: 15,
    filter: ["all", ["==", ["get", "elementType"], "cliff"], ["==", ["geometry-type"], "LineString"]],
    ...CLIFF_LINE_LABEL_STYLE,
  },
  {
    // Nodes of every visible cliff way, selectable and draggable while a cliff is being edited
    // (issue #536). One feature per unique node, pushed with the cliff-points source data.
    id: "cliff-edit-nodes",
    type: "circle",
    source: "cliff-edit-nodes",
    minzoom: CLIFFS_MIN_ZOOM,
    filter: ["==", ["geometry-type"], "Point"],
    paint: {
      "circle-radius": [
        "case",
        ["boolean", ["get", "selected"], false],
        EDIT_HANDLES.selectedRadius,
        ["boolean", ["get", "pending"], false],
        EDIT_HANDLES.pendingRadius,
        EDIT_HANDLES.nodeRadius,
      ],
      "circle-color": [
        "case",
        ["boolean", ["get", "selected"], false],
        EDIT_HANDLES.selectedColor,
        ["boolean", ["get", "pending"], false],
        EDIT_HANDLES.pendingColor,
        EDIT_HANDLES.nodeColor,
      ],
      "circle-stroke-color": EDIT_HANDLES.outlineColor,
      "circle-stroke-width": EDIT_HANDLES.outlineWidth,
    },
  },
  {
    id: "areas",
    type: "circle",
    source: "route-clusters",
    minzoom: 11,
    filter: ["==", ["get", "elementType"], "area"],
    paint: CLUSTER_CIRCLE_PAINT,
  },
  {
    id: "gyms",
    type: "circle",
    source: "route-clusters",
    minzoom: 11,
    filter: ["==", ["get", "elementType"], "gym"],
    paint: CLUSTER_CIRCLE_PAINT,
  },
  {
    // Marker clustering (issue #196): routes are clustered at low zoom instead of only being
    // added past a zoom threshold. Clicking a cluster expands it. Each cluster renders as a pie
    // chart of its climb types (issue #396): the map draws one canvas icon per rendered cluster
    // (pie-<cluster_id>), from the counts aggregated by the clusterer itself.
    id: "clusters",
    type: "symbol",
    source: "route-clusters",
    filter: ["has", "point_count"],
    layout: {
      "icon-image": ["concat", "pie-", ["to-string", ["get", "cluster_id"]]],
      "icon-size": ["interpolate", ["linear"], ["get", "point_count"], 2, 0.62, 10, 0.87, 50, 1.12, 200, 1.37],
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
    },
  },
  {
    id: "cluster-count",
    type: "symbol",
    source: "route-clusters",
    filter: ["has", "point_count"],
    layout: {
      "text-font": LABEL_FONT,
      "text-field": ["get", "point_count_abbreviated"],
      "text-size": 11,
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
    paint: {
      "text-color": "#ffffff",
      "text-halo-color": "#1e293b",
      "text-halo-width": 1,
    },
  },
  {
    // Individual (unclustered) route points only render when zoomed in: at low zoom every route
    // far from its neighbours would show as a lone dot, flooding the dezoomed map (issue #272).
    // Clusters keep representing the dense areas, and the parent crags stay visible as areas.
    id: "routes",
    type: "circle",
    source: "route-clusters",
    minzoom: 11,
    filter: [
      "all",
      ["==", ["geometry-type"], "Point"],
      ["!", ["has", "point_count"]],
      ["==", ["get", "elementType"], "route"],
    ],
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 2.5, 12, 4, 15, 5.5, 18, 7.5],
      "circle-color": ["get", "fillColor"],
      "circle-stroke-color": ["get", "strokeColor"],
      "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 8, 1, 14, 1.5, 17, 2],
      "circle-opacity": DIMMED_OPACITY,
      "circle-stroke-opacity": DIMMED_OPACITY,
    },
  },
  {
    // Selected route on the clustered route source (issue #196): routes no longer live in the
    // climbing-elements source, which is now reserved for areas, gyms, cliffs, and sectors
    id: "selected-ring-routes",
    type: "circle",
    source: "route-clusters",
    filter: [
      "all",
      ["==", ["geometry-type"], "Point"],
      ["!", ["has", "point_count"]],
      ["==", ["get", "elementType"], "route"],
      ["==", ["get", "slug"], ""],
    ],
    paint: SELECTED_RING_PAINT,
  },
  {
    id: "selected-ring",
    type: "circle",
    source: "route-clusters",
    filter: [
      "all",
      ["==", ["geometry-type"], "Point"],
      ["!=", ["get", "elementType"], "sector"],
      ["!=", ["get", "elementType"], "route"],
      ["==", ["get", "slug"], ""],
    ],
    paint: SELECTED_RING_PAINT,
  },
  {
    id: "route-labels",
    type: "symbol",
    source: "route-clusters",
    minzoom: 14,
    filter: [
      "all",
      ["==", ["geometry-type"], "Point"],
      ["!", ["has", "point_count"]],
      ["==", ["get", "elementType"], "route"],
    ],
    layout: {
      "text-font": LABEL_FONT,
      "text-field": ["get", "name"],
      "text-size": 11,
      "text-anchor": "bottom",
      "text-offset": [0, -0.7],
      "text-optional": true,
      "text-allow-overlap": false,
      "text-ignore-placement": false,
    },
    paint: {
      "text-color": "#1e293b",
      "text-halo-color": "#ffffff",
      "text-halo-width": 1.5,
      "text-opacity": DIMMED_OPACITY,
    },
  },
  {
    // Cliff names, shown when the cliffs are actually discernible (issue #196)
    id: "cliff-labels",
    type: "symbol",
    source: "climbing-elements",
    minzoom: 15,
    filter: ["==", ["get", "elementType"], "cliff"],
    ...CLIFF_LINE_LABEL_STYLE,
  },
  {
    // Line joining the bottom and top points of the currently open multipitch route (issue #135)
    id: "selected-route-line",
    type: "line",
    source: "route-line",
    filter: ["==", ["geometry-type"], "LineString"],
    paint: {
      "line-color": "#2563eb",
      "line-width": 2.5,
      "line-dasharray": [2, 2],
    },
  },
  {
    // Geometry of the way mapped as the currently open route (issue #280)
    id: "way-line",
    type: "line",
    source: "way-line",
    filter: ["==", ["geometry-type"], "LineString"],
    paint: {
      "line-color": "#2563eb",
      "line-width": 3,
      "line-opacity": 0.85,
    },
  },
  {
    // Lines of the route ways around the current view, fetched live from the OSM API: they show
    // without being selected, next to their clustered center points (issues #280, #375)
    id: "route-ways",
    type: "line",
    source: "route-ways",
    minzoom: 14,
    filter: ["==", ["geometry-type"], "LineString"],
    paint: {
      "line-color": "#64748b",
      "line-width": 2.5,
      "line-opacity": DIMMED_OPACITY,
    },
  },
  {
    // Nodes of the currently open route way: drag them to reshape the route (issue #375)
    id: "way-points",
    type: "circle",
    source: "way-points",
    minzoom: 14,
    filter: ["==", ["geometry-type"], "Point"],
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 14, 3.5, 18, 6],
      "circle-color": ["case", ["get", "pending"], "#d97706", "#2563eb"],
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 1.5,
    },
  },
];
