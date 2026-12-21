import type { GeoJSONSource, Map as MapLibreMap } from "#lib/maplibre.js";
import type { MapElementFeature } from "#lib/data/db/types.js";
import { segmentsCross } from "../../../routes/edit-map/geometry.js";

/**
 * Shift+drag draws a freehand lasso and selects every route inside or crossing it, like the
 * sidebar selection (issue #442). The lasso replaces the default box zoom.
 */

export type LassoPoint = { x: number; y: number };

/** Coordinates of every vertex of a rendered feature line or polygon, for the lasso hit test */
function featureLineCoordinates(geometry: GeoJSON.Geometry): [number, number][] {
  if (geometry.type === "LineString") return geometry.coordinates as [number, number][];
  if (geometry.type === "MultiLineString") return geometry.coordinates.flat() as [number, number][];
  if (geometry.type === "Point") return [geometry.coordinates as [number, number]];
  if (geometry.type === "Polygon") return (geometry.coordinates[0] ?? []) as [number, number][];
  return [];
}

/** Even-odd ray casting against the closed freehand lasso */
export function pointInPolygon(point: LassoPoint, polygon: LassoPoint[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x)
      inside = !inside;
  }
  return inside;
}

/** True when any route segment crosses a lasso edge, so routes poking through the shape are caught too */
function lineCrossesPolygon(points: LassoPoint[], polygon: LassoPoint[]) {
  const toPositions = (pts: LassoPoint[]) => pts.map((p) => [p.x, p.y] as GeoJSON.Position);
  const positions = toPositions(points);
  const polygonPositions = toPositions(polygon);
  for (let i = 1; i < positions.length; i++) {
    for (let j = 1; j < polygonPositions.length; j++) {
      if (segmentsCross(positions[i - 1]!, positions[i]!, polygonPositions[j - 1]!, polygonPositions[j]!)) return true;
    }
  }
  return false;
}

export interface LassoDeps {
  /** Whether a mode that must not lasso is active (placement pin, drawing, heatmap bbox selection) */
  busy: () => boolean;
  /** Called when the lasso starts, so the click that follows the drag does not navigate */
  suppressClick: () => void;
  /** Clears the click suppression right after the lasso closes */
  releaseClick: () => void;
  /** Receives the slugs of the selected features */
  select: (slugs: string[]) => void;
  /** Whether the sidebar selection currently holds any feature */
  hasSelection: () => boolean;
  /** Whether the given slug is part of the sidebar selection */
  isSelected: (slug: string) => boolean;
}

export function setupLasso(map: MapLibreMap, deps: LassoDeps) {
  let overlay: SVGSVGElement | undefined;
  let path: SVGPathElement | undefined;
  let trace: LassoPoint[] | undefined;

  function endLasso() {
    overlay?.remove();
    overlay = path = undefined;
    trace = undefined;
    map.getCanvas().style.cursor = "";
  }

  function updateTrace(point: LassoPoint) {
    if (!trace || !path) return;
    const last = trace.at(-1);
    // Skip points closer than 2px: keeps the SVG path and the hit-test polygon small
    if (last && Math.hypot(point.x - last.x, point.y - last.y) < 2) return;
    trace.push(point);
    path.setAttribute("d", `M${trace.map((p) => `${Math.round(p.x)} ${Math.round(p.y)}`).join("L")}`);
  }

  map.on("mousedown", (e) => {
    if (deps.busy() || !e.originalEvent.shiftKey || e.originalEvent.button !== 0 || trace) return;
    // Without the default box zoom, shift+drag would pan the map: freeze it while selecting
    e.preventDefault();
    deps.suppressClick();
    trace = [e.point];
    overlay = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    overlay.classList.add("map-lasso-overlay");
    path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.classList.add("map-lasso");
    overlay.appendChild(path);
    map.getContainer().appendChild(overlay);
  });

  map.on("mousemove", (e) => {
    if (trace) updateTrace(e.point);
  });

  map.on("mouseup", (e) => {
    if (!trace) return;
    updateTrace(e.point);
    const polygon = trace;
    endLasso();
    const slugs = new Set<string>();
    // Every mapped element with a position is selectable (issue #442): routes, areas, sectors,
    // gyms and cliffs. Clusters (issue #196) are expanded to their leaves, tested individually.
    const rendered = [
      ...map.queryRenderedFeatures({ layers: ["routes", "areas", "gyms", "sectors-fill"] }),
      ...map.queryRenderedFeatures({ layers: ["clusters"] }),
    ];
    const leafPromises: Promise<void>[] = [];
    const leafHit = (leaf: MapElementFeature) => {
      const points = featureLineCoordinates(leaf.geometry).map((c) => map.project(c));
      if (points.some((p) => pointInPolygon(p, polygon)) || lineCrossesPolygon(points, polygon)) return true;
      // Polygons enclosing their children (issue #444): a lasso drawn entirely inside the
      // polygon has no vertex inside it, so test the other way around too
      if (leaf.geometry.type === "Polygon") {
        return polygon.some((p) => pointInPolygon(p, points as LassoPoint[]));
      }
      return false;
    };
    for (const feature of rendered) {
      const clusterId = feature.properties?.cluster_id as number | undefined;
      if (clusterId !== undefined) {
        const source = map.getSource<GeoJSONSource>("route-clusters");
        if (!source) continue;
        const count = Number(feature.properties?.point_count ?? 0);
        if (count <= 0) continue;
        leafPromises.push(
          source
            .getClusterLeaves(clusterId, count, 0)
            .then((leaves) => {
              for (const leaf of leaves as unknown as MapElementFeature[]) {
                if (leafHit(leaf)) {
                  const slug = leaf.properties?.slug;
                  if (typeof slug === "string") slugs.add(slug);
                }
              }
            })
            .catch(() => {}),
        );
        continue;
      }
      if (leafHit(feature as unknown as MapElementFeature)) {
        const slug = feature.properties?.slug;
        if (typeof slug === "string") slugs.add(slug);
      }
    }
    // The click event fires right after mouseup: swallow it so it does not navigate
    setTimeout(() => deps.releaseClick(), 0);
    void Promise.all(leafPromises).then(() => {
      if (slugs.size > 0) deps.select([...slugs]);
    });
  });

  // Right-clicking a selected route opens the same bulk context menu as the sidebar selection.
  // Right-drag rotates the 3D view: the menu only opens for a click without movement
  // and only when the click lands on one of the selected routes.
  let contextMenuStart: { x: number; y: number } | undefined;

  map.on("mousedown", (e) => {
    if (e.originalEvent.button === 2) contextMenuStart = { x: e.point.x, y: e.point.y };
  });

  // The map never shows the browser menu: the bulk menu is dispatched on mouseup below
  map.getCanvas().addEventListener("contextmenu", (e) => e.preventDefault());

  map.on("mouseup", (e) => {
    if (e.originalEvent.button !== 2 || !contextMenuStart) return;
    const moved = Math.hypot(e.point.x - contextMenuStart.x, e.point.y - contextMenuStart.y);
    contextMenuStart = undefined;
    if (moved > 3 || !deps.hasSelection()) return;
    const onSelected = map
      .queryRenderedFeatures(e.point, { layers: ["routes", "selected-ring", "route-labels"] })
      .some((f) => typeof f.properties?.slug === "string" && deps.isSelected(f.properties.slug as string));
    if (!onSelected) return;
    const tree = document.querySelector<HTMLDivElement>('[role="tree"]');
    if (!tree) return;
    tree.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: e.originalEvent.clientX,
        clientY: e.originalEvent.clientY,
      }),
    );
  });
}
