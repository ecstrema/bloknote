import type { OsmFeature, OsmNode, OsmRelation, OsmWay } from "osm-api";
import type { DataTree } from "#lib/types.js";

/**
 * Shared OSM test factories (issue #680): the unit tests used to duplicate makeNode/makeRelation
 * with slightly different signatures, so they now share one set. The optional parameters cover
 * every current use case: positions, tags, relation members and extra feature fields.
 */

export function makeNode(id: number, lat = 48.4, lon = 2.6, tags: Record<string, string> = {}): OsmNode {
  return { type: "node", id, version: 1, lat, lon, tags, changeset: 1, timestamp: "", uid: 1, user: "tester" };
}

export function makeRelation(
  id: number,
  members: OsmRelation["members"] = [],
  tags: Record<string, string> = {},
  // Extra fields some OSM responses carry, like the `center` of bbox relations
  extra: Partial<OsmRelation> & { center?: { lat: number; lon: number } } = {},
): OsmRelation {
  return { type: "relation", id, version: 1, members, tags, changeset: 1, timestamp: "", uid: 1, user: "tester", ...extra };
}

export function makeWay(id: number, nodes: OsmNode[], tags: Record<string, string> = { natural: "cliff" }): OsmWay {
  return { type: "way", id, version: 1, nodes: nodes.map((node) => node.id), tags, changeset: 1, timestamp: "", uid: 1, user: "tester" };
}

export function makeMember(type: OsmRelation["members"][number]["type"], ref: number): OsmRelation["members"][number] {
  return { type, ref, role: "" };
}

export function makeTreeNode(feature: OsmFeature, children?: Record<string, DataTree>): DataTree {
  return children ? { feature, children } : { feature };
}
