import { tryOverpassInstances } from "@bloknote/common";

import type { MapCoordinates } from "#lib/data/map-providers.js";

/** The nearest parking found per element, cached for the session */
const parkings = new Map<string, Promise<MapCoordinates | undefined>>();

/**
 * The nearest `amenity=parking` around a position, used as the "Open in..." navigation target of
 * areas (issue #179): the climbing dataset holds no parking data, so this queries Overpass on
 * demand. Failures (e.g. offline) resolve to undefined: the feature's own position stays the
 * target. Results are cached per key (typically `${type}/${id}` of the feature) for the session.
 */
export function findNearestParking(key: string, coordinates: MapCoordinates): Promise<MapCoordinates | undefined> {
  let pending = parkings.get(key);
  if (!pending) {
    pending = queryNearestParking(coordinates).catch(() => undefined);
    parkings.set(key, pending);
  }
  return pending;
}

async function queryNearestParking({ lat, lon }: MapCoordinates): Promise<MapCoordinates | undefined> {
  const query =
    `[out:json][timeout:25];` +
    `(node(around:2000,${lat},${lon})["amenity"="parking"];way(around:2000,${lat},${lon})["amenity"="parking"];);` +
    `out center;`;
  const data = await tryOverpassInstances(async (endpoint) => {
    const response = await fetch(endpoint, { method: "POST", body: query });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return (await response.json()) as {
      elements: { lat?: number; lon?: number; center?: { lat: number; lon: number } }[];
    };
  });
  let nearest: MapCoordinates | undefined;
  let nearestDistance = Infinity;
  for (const element of data.elements) {
    const position =
      element.lat !== undefined && element.lon !== undefined ? { lat: element.lat, lon: element.lon } : element.center;
    if (!position) continue;
    const distance = squaredDistance(position, { lat, lon });
    if (distance < nearestDistance) {
      nearest = position;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/** Equirectangular squared distance, good enough to pick the nearest of the parkings around a point */
function squaredDistance(a: MapCoordinates, b: MapCoordinates): number {
  const x = (a.lon - b.lon) * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  const y = a.lat - b.lat;
  return x * x + y * y;
}
