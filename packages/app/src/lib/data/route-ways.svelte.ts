import { getFeatures, type OsmNode, type OsmWay } from "osm-api";
import { SvelteMap } from "svelte/reactivity";
import { orderedWayCoordinates } from "#components/location-map-helper.js";
import type { OsmUser } from "./network/osm.svelte.js";

/**
 * Routes mapped as OSM ways (issue #375). Their line geometry lives only on OpenStreetMap: it is
 * fetched here in batched requests and drawn by the map next to the clustered center points
 * (issue #280). Offline the fetches resolve to nothing and the ways keep showing as points only.
 */
export interface RouteWayGeometry {
  way: OsmWay;
  /** The nodes of the way, carrying lat/lon and the version needed for edits */
  nodes: OsmNode[];
  /** Node coordinates in the way's own order */
  coordinates: [number, number][];
}

/** The OSM API multi-fetch is a GET: never ask for more ids than this per request */
const IDS_PER_REQUEST = 500;

const wayCache = new Map<number, Promise<OsmWay | undefined>>();
const nodeCache = new Map<number, Promise<OsmNode | undefined>>();

/** Fetches the given route ways with their node geometry, memoized per way */
export async function getRouteWays(ids: number[]): Promise<RouteWayGeometry[]> {
  const unique = [...new Set(ids)];
  const missing = unique.filter((id) => !wayCache.has(id));
  for (let index = 0; index < missing.length; index += IDS_PER_REQUEST) {
    const chunk = missing.slice(index, index + IDS_PER_REQUEST);
    const request = getFeatures("way", chunk)
      .then((ways) => ways as OsmWay[])
      .catch(() => {
        // Offline: retry on the next view, the failure is not memoized
        for (const id of chunk) wayCache.delete(id);
        return [] as OsmWay[];
      });
    for (const id of chunk) {
      wayCache.set(id, request.then((ways) => ways.find((way) => way.id === id)));
    }
  }
  const ways = (
    await Promise.all(unique.map((id) => wayCache.get(id)))
  ).filter((way): way is OsmWay => way?.nodes !== undefined && way.nodes.length >= 2);
  const geometries = await Promise.all(ways.map(async (way) => toGeometry(way)));
  return geometries.filter((geometry): geometry is RouteWayGeometry => geometry !== undefined);
}

async function toGeometry(way: OsmWay): Promise<RouteWayGeometry | undefined> {
  const nodes = await getNodes(way.nodes ?? []);
  const coordinates = orderedWayCoordinates(way, nodes);
  return coordinates.length >= 2 ? { way, nodes, coordinates } : undefined;
}

/** Fetches nodes by id, de-duplicated and chunked, memoized per node */
async function getNodes(ids: number[]): Promise<OsmNode[]> {
  const unique = [...new Set(ids)];
  const missing = unique.filter((id) => !nodeCache.has(id));
  for (let index = 0; index < missing.length; index += IDS_PER_REQUEST) {
    const chunk = missing.slice(index, index + IDS_PER_REQUEST);
    const request = getFeatures("node", chunk)
      .then((nodes) => nodes as OsmNode[])
      .catch(() => {
        // Offline: retry on the next view, the failure is not memoized
        for (const id of chunk) nodeCache.delete(id);
        return [] as OsmNode[];
      });
    for (const id of chunk) {
      nodeCache.set(id, request.then((nodes) => nodes.find((node) => node.id === id)));
    }
  }
  const nodes = await Promise.all(unique.map((id) => nodeCache.get(id)));
  return nodes.filter((node): node is OsmNode => node !== undefined);
}

/** Way nodes dragged to a new position, pending upload with the next changeset, by node id */
export const movedWayNodes = new SvelteMap<number, { initial: OsmNode; final: OsmNode }>();

/** Bumped on every pending move: the map effects redraw the way sources from this */
export const routeWayEdits = $state({ revision: 0 });

/**
 * Records a move of a route way node as a pending OSM edit (issue #375): it flows through the
 * regular changeset submission, like the cliff node moves (issue #55).
 */
export function moveWayNode(
  osmUser: OsmUser,
  node: OsmNode,
  position: { lat: number; lon: number },
): void {
  const pending = movedWayNodes.get(node.id);
  const initial = pending?.initial ?? node;
  const final = { ...(pending?.final ?? node), lat: position.lat, lon: position.lon };
  movedWayNodes.set(node.id, { initial, final });
  routeWayEdits.revision++;
  osmUser.markAsDirty(initial, `way-node/n${node.id}`, final);
}
