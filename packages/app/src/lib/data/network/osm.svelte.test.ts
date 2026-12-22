import { describe, expect, it } from "vitest";
import type { OsmNode, OsmRelation, OsmWay } from "osm-api";
import { OsmUser, orderCreatedForDiffUpload, remapTemporaryRefs } from "./osm.svelte.js";
import { localDb } from "#lib/data/db/local-db.svelte.js";

function node(id: number, name: string): OsmNode {
  return {
    type: "node",
    id,
    version: 0,
    lat: 45,
    lon: 5,
    changeset: 0,
    timestamp: "",
    uid: -1,
    user: "",
    tags: { sport: "climbing", climbing: "route_bottom", name },
  };
}

function relation(id: number, name: string, members: OsmRelation["members"]): OsmRelation {
  return {
    type: "relation",
    id,
    version: 0,
    changeset: 0,
    timestamp: "",
    uid: -1,
    user: "",
    members,
    tags: { sport: "climbing", climbing: "area", name },
  };
}

describe("orderCreatedForDiffUpload", () => {
  it("moves placeholder definitions before the relations referencing them", () => {
    // The changes map holds the crag first: it was created before the sector placed inside it
    const sector = relation(-1221, "Sector", []);
    const crag = relation(-1220, "Crag", [{ type: "relation", ref: -1221, role: "" }]);
    const route = node(-1222, "Route");

    const ordered = orderCreatedForDiffUpload([crag, sector, route]);

    // The crag is emitted last: the sector it references comes before it
    expect(ordered.map((f) => f.id)).toEqual([-1221, -1222, -1220]);
  });

  it("keeps independent elements in insertion order", () => {
    const a = node(-1, "A");
    const b = relation(-2, "B", [{ type: "node", ref: 123, role: "" }]);
    const c = node(-3, "C");

    expect(orderCreatedForDiffUpload([a, b, c]).map((f) => f.id)).toEqual([-1, -2, -3]);
  });

  it("handles deep chains of nested creations", () => {
    const route = node(-3, "Route");
    const sector = relation(-2, "Sector", [{ type: "node", ref: -3, role: "" }]);
    const crag = relation(-1, "Crag", [{ type: "relation", ref: -2, role: "" }]);

    expect(orderCreatedForDiffUpload([crag, sector, route]).map((f) => f.id)).toEqual([-3, -2, -1]);
  });
});

describe("orderCreatedForDiffUpload with ways", () => {
  function way(id: number, nodes: number[]): OsmWay {
    return {
      type: "way",
      id,
      version: 0,
      changeset: 0,
      timestamp: "",
      uid: -1,
      user: "",
      nodes,
      tags: { natural: "cliff" },
    };
  }

  it("moves placeholder nodes before the ways referencing them", () => {
    const n1 = node(-1, "A");
    const n2 = node(-2, "B");
    const cliff = way(-3, [-1, -2]);

    expect(orderCreatedForDiffUpload([cliff, n1, n2]).map((f) => f.id)).toEqual([-1, -2, -3]);
  });

  it("keeps ways referencing existing nodes in place", () => {
    const cliff = way(-1, [10, 11]);
    const n1 = node(-2, "A");

    expect(orderCreatedForDiffUpload([cliff, n1]).map((f) => f.id)).toEqual([-1, -2]);
  });
});

describe("remapTemporaryRefs", () => {
  function way(id: number, nodes: number[]): OsmWay {
    return {
      type: "way",
      id,
      version: 0,
      changeset: 0,
      timestamp: "",
      uid: -1,
      user: "",
      nodes,
      tags: { natural: "cliff" },
    };
  }

  const remaps = new Map([
    ["way:-10", 555],
    ["node:-20", 66],
  ]);

  it("remaps relation members pointing at created elements", () => {
    const crag = relation(1, "Crag", [
      { type: "way", ref: -10, role: "" },
      { type: "relation", ref: 42, role: "subarea" },
    ]);

    expect(remapTemporaryRefs(crag, remaps)).toBe(true);
    expect(crag.members).toEqual([
      { type: "way", ref: 555, role: "" },
      { type: "relation", ref: 42, role: "subarea" },
    ]);
  });

  it("remaps way node lists pointing at created nodes", () => {
    const cliff = way(2, [-20, 12, 13]);

    expect(remapTemporaryRefs(cliff, remaps)).toBe(true);
    expect(cliff.nodes).toEqual([66, 12, 13]);
  });

  it("keeps references without a remap (still pending creations)", () => {
    const sector = relation(1, "Sector", [{ type: "node", ref: -99, role: "" }]);
    const cliff = way(2, [-99]);

    expect(remapTemporaryRefs(sector, remaps)).toBe(false);
    expect(remapTemporaryRefs(cliff, remaps)).toBe(false);
    expect(sector.members[0]!.ref).toBe(-99);
    expect(cliff.nodes).toEqual([-99]);
  });

  it("reports no change for nodes and features without temporary references", () => {
    const route = node(1, "Route");
    const crag = relation(2, "Crag", [{ type: "node", ref: 12, role: "" }]);
    const cliff = way(3, [12, 13]);

    expect(remapTemporaryRefs(route, remaps)).toBe(false);
    expect(remapTemporaryRefs(crag, remaps)).toBe(false);
    expect(remapTemporaryRefs(cliff, remaps)).toBe(false);
  });
});

describe("pending edits in the local database", () => {
  it("hands the pending edits to the local database, with the element each was made on", () => {
    const user = new OsmUser();
    const edited = { ...node(1, "A"), tags: { ...node(1, "A").tags, name: "A edited" } };
    user.markAsDirty(node(1, "A"), "fr/n1", edited);
    user.markAsDirty(node(2, "B"), "fr/n2", undefined);
    user.markAsDirty(undefined, "fr/n-3", node(-3, "C"));
    // Back to the original: no longer pending, so the database sync puts the dataset row back
    user.markAsDirty(node(4, "D"), "fr/n4", { ...node(4, "D"), lat: 46 });
    user.markAsDirty(node(4, "D"), "fr/n4", node(4, "D"));

    expect(localDb.pendingEdits()).toEqual([
      ["fr/n1", edited, "node-1"],
      ["fr/n2", null, "node-2"],
      ["fr/n-3", node(-3, "C"), "node--3"],
    ]);
  });

  it("keeps the moves of unmodified elements, without making them changes (issue #728)", () => {
    const user = new OsmUser();
    user.recordMove("fr/a/n1", "fr/b/n1", node(1, "A"));
    const edited = { ...node(2, "B"), tags: { ...node(2, "B").tags, name: "B edited" } };
    user.markAsDirty(node(2, "B"), "fr/a/n2", edited);
    user.recordMove("fr/a/n2", "fr/b/n2", edited);
    // Moved there and back: nothing left to keep
    user.recordMove("fr/a/n3", "fr/b/n3", node(3, "C"));
    user.recordMove("fr/b/n3", "fr/a/n3", node(3, "C"));

    expect([...user.changes.keys()]).toEqual(["fr/b/n2"]);
    expect(localDb.pendingEdits()).toEqual([
      ["fr/a/n1", null, "node-1"],
      ["fr/a/n2", null, "node-2"],
      ["fr/b/n1", node(1, "A"), "node-1"],
      ["fr/b/n2", edited, "node-2"],
    ]);
  });
});
