import type { GeoJSONSource, Map as MapLibreMap } from "#lib/maplibre.js";
import { clusterPieCounts, clusterPieImage, PIE_PIXEL_RATIO } from "../location-map-helper.js";
/**
 * Canvas pie icons of the route clusters (issue #396), registered on demand when the cluster is
 * queryable.
 */

/**
 * Registers the canvas icon of a cluster ("pie-<cluster_id>", issue #396) when the style asks
 * for it and the cluster is actually visible to a query: this covers re-placements (e.g. after
 * pruning, or after the camera moved). During the very first placement of a tile the cluster is
 * not queryable yet — neither from the source cache nor as a rendered feature (issue #472) — so
 * addClusterPieImages below adds the icon afterwards, which makes MapLibre reload the tile and
 * re-run the placement with its icon.
 */
export function addClusterPieImage(map: MapLibreMap, clusterId: number): boolean {
  const key = `pie-${clusterId}`;
  if (map.hasImage(key)) return true;
  const feature =
    map.querySourceFeatures("route-clusters").find((f) => f.properties?.cluster_id === clusterId) ??
    map.queryRenderedFeatures({ layers: ["clusters"] }).find((f) => f.properties?.cluster_id === clusterId);
  if (!feature) return false;
  const image = clusterPieImage(clusterPieCounts(feature.properties as Record<string, unknown>));
  if (!image) return false;
  map.addImage(key, image, { pixelRatio: PIE_PIXEL_RATIO });
  return true;
}

/** Adds the pie icon of every cluster held by the loaded source tiles (issues #396, #472) */
export function addClusterPieImages(map: MapLibreMap) {
  if (!map.getLayer("clusters")) return;
  for (const feature of map.querySourceFeatures("route-clusters")) {
    const clusterId = feature.properties?.cluster_id;
    if (clusterId === undefined || !feature.properties?.point_count) continue;
    addClusterPieImage(map, clusterId);
  }
}

/** Prunes the pie icons of the clusters that no loaded source tile holds anymore (issue #396) */
export function pruneClusterPies(map: MapLibreMap) {
  const current = new Set(
    map
      .querySourceFeatures("route-clusters")
      .filter((f) => f.properties?.cluster_id !== undefined)
      .map((f) => `pie-${f.properties?.cluster_id}`),
  );
  for (const key of map.listImages()) {
    if (key.startsWith("pie-") && !current.has(key)) map.removeImage(key);
  }
}
