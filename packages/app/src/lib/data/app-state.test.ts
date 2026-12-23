import { describe, expect, it, beforeEach } from "vitest";
import type { OsmNode, OsmRelation, OsmWay } from "osm-api";
import { AppDataTree } from "./app-data-tree.svelte.js";
import { AppState, commonParentSlug } from "./app-state.js";
import { UndoManager } from "./undo/undo-stack.svelte.js";
import { OsmUser } from "./network/osm.svelte.js";
import { getFeatureDiagnostics } from "./parse/diagnostics.js";
import { registerCreatedCliffWay, resetCliffWaysForTests } from "./cliff-ways.svelte.js";
import { snapshot } from "#lib/helpers/svelte.svelte.js";
import { makeNode, makeRelation as makeRelationFeature } from "./test-factories.js";

function makeRoute(id: number, name: string): OsmNode {
  return makeNode(id, 48.4, 2.6, { sport: "climbing", climbing: "route_bottom", name });
}

function makeRelation(id: number, name: string, members: OsmRelation["members"] = []): OsmRelation {
  return makeRelationFeature(id, members, { sport: "climbing", climbing: "area", name });
}

function makeState() {
  const r1 = makeRoute(101, "Route 1");
  const r2 = makeRoute(102, "Route 2");
  const crag = makeRelation(201, "Crag A", [
    { type: "node", ref: 101, role: "" },
    { type: "node", ref: 102, role: "" },
  ]);

  const tree = new AppDataTree({
    feature: { type: "geographic", name: "world" },
    childrenFetched: true,
    children: {
      "europe/france/fontainebleau": {
        feature: { type: "geographic", name: "fontainebleau" },
        childrenFetched: true,
        children: {
          "europe/france/fontainebleau/crag-a": {
            feature: crag,
            childrenFetched: true,
            children: {
              "europe/france/fontainebleau/crag-a/r1": { feature: r1 },
              "europe/france/fontainebleau/crag-a/r2": { feature: r2 },
            },
          },
        },
      },
    },
  });

  // Register nodes into #parentMap via integrateNodeIntoTree
  const region = tree.root.children!["europe/france/fontainebleau"]!;
  tree.integrateNodeIntoTree(region, "europe/france/fontainebleau", "");
  const cragNode = region.children!["europe/france/fontainebleau/crag-a"]!;
  tree.integrateNodeIntoTree(cragNode, "europe/france/fontainebleau/crag-a", "europe/france/fontainebleau");

  const state = new AppState(tree, { slugs: [], items: [] }, { current: tree.root }, new OsmUser(), new UndoManager());
  return { state, tree, cragNode };
}

describe("commonParentSlug", () => {
  it("computes the longest common parent path of selected slugs", () => {
    expect(commonParentSlug(["a/b/c/1", "a/b/c/2"])).toBe("a/b/c");
    expect(commonParentSlug(["a/b/c/1", "a/b/d/2"])).toBe("a/b");
    expect(commonParentSlug(["a/1", "b/2"])).toBe("");
    expect(commonParentSlug([])).toBeUndefined();
  });
});

describe("AppState.replaceRelationMember", () => {
  it("swaps a member for another one keeping its role, with undo (issue #392)", () => {
    const { state, tree } = makeState();
    const cragSlug = "europe/france/fontainebleau/crag-a";

    state.replaceRelationMember(cragSlug, { type: "node", id: 101 }, { type: "way", id: 555 });
    const crag = tree.getReactiveNode(cragSlug)!.feature as OsmRelation;
    expect(crag.members).toEqual([
      { type: "way", ref: 555, role: "" },
      { type: "node", ref: 102, role: "" },
    ]);
    expect(state.osmUser.changes.get(cragSlug)).toBeDefined();

    state.undoStack.undo();
    expect((tree.getReactiveNode(cragSlug)!.feature as OsmRelation).members.map((m) => m.ref)).toEqual([101, 102]);
    expect(state.osmUser.changes.size).toBe(0);
  });
});

describe("AppState.createSectorWithItems", () => {
  it("creates a new sector, moves selected routes into it, and supports undo/redo", () => {
    const { state, tree, cragNode } = makeState();
    const s1 = "europe/france/fontainebleau/crag-a/r1";
    const s2 = "europe/france/fontainebleau/crag-a/r2";

    const sectorSlug = state.createSectorWithItems([s1, s2], "New Sector");
    expect(sectorSlug).toBeDefined();
    expect(sectorSlug!.startsWith("europe/france/fontainebleau/crag-a/")).toBe(true);

    const sectorNode = tree.getReactiveNode(sectorSlug!);
    expect(sectorNode).toBeDefined();
    expect(sectorNode!.feature.type).toBe("relation");
    expect((sectorNode!.feature as OsmRelation).tags?.name).toBe("New Sector");
    expect((sectorNode!.feature as OsmRelation).members.map((m) => m.ref)).toEqual([101, 102]);
    expect(Object.keys(sectorNode!.children ?? {})).toEqual([`${sectorSlug}/r1`, `${sectorSlug}/r2`]);

    // Old parent no longer contains the moved routes, and holds the new sector
    const cragRel = cragNode.feature as OsmRelation;
    expect(cragNode.children![s1]).toBeUndefined();
    expect(cragNode.children![s2]).toBeUndefined();
    expect(cragRel.members.map((m) => m.ref)).toEqual([(sectorNode!.feature as OsmRelation).id]);

    // Undo restores original state completely
    state.undoStack.undo();
    expect(tree.getReactiveNode(sectorSlug!)).toBeUndefined();
    expect(cragNode.children![s1]).toBeDefined();
    expect(cragNode.children![s2]).toBeDefined();
    expect(cragRel.members.map((m) => m.ref)).toEqual([101, 102]);
    expect(state.osmUser.changes.size).toBe(0);

    // Redo reapplies the move
    state.undoStack.redo();
    expect(tree.getReactiveNode(sectorSlug!)).toBeDefined();
    expect(cragNode.children![s1]).toBeUndefined();
    expect(cragNode.children![s2]).toBeUndefined();
  });

  it("supports bulk grading scale conversion, climbing type change, move, and delete with undo", () => {
    const { state, tree, cragNode } = makeState();
    const s1 = "europe/france/fontainebleau/crag-a/r1";
    const s2 = "europe/france/fontainebleau/crag-a/r2";
    state.setTag(s1, "climbing:grade:french", "6a");
    state.setTag(s2, "climbing:grade:french", "7a");

    expect(state.bulkChangeGradingScale([s1, s2], "YDS")).toBe(2);
    expect((tree.getReactiveNode(s1)!.feature as OsmNode).tags).toMatchObject({ "climbing:grade:yds_class": "5.10a" });
    expect((tree.getReactiveNode(s2)!.feature as OsmNode).tags).toMatchObject({ "climbing:grade:yds_class": "5.11d" });
    expect((tree.getReactiveNode(s1)!.feature as OsmNode).tags?.["climbing:grade:french"]).toBeUndefined();

    expect(state.bulkSetClimbingType([s1, s2], "trad")).toBe(2);
    expect((tree.getReactiveNode(s1)!.feature as OsmNode).tags?.["climbing:trad"]).toBe("yes");

    // Moving items into geographic regions is rejected: their placement is derived from
    // the boundary data and would be lost on rebuild (fix #119).
    expect(state.moveItemsToParent([s1], "europe/france/fontainebleau")).toEqual([]);
    expect(tree.getReactiveNode(s1)).toBeDefined();
    expect(cragNode.children![s1]).toBeDefined();

    state.deleteNodes([s2]);
    expect(tree.getReactiveNode(s2)).toBeUndefined();
    expect(state.osmUser.changes.get(s2)?.final).toBeUndefined();
    // An area holding only routes is a crag (issue #571): deleting the second route promoted it
    expect((cragNode.feature as OsmRelation).tags?.climbing).toBe("crag");

    state.undoStack.undo();
    expect((cragNode.feature as OsmRelation).tags?.climbing).toBe("area");
    state.undoStack.undo();
    expect(tree.getReactiveNode(s2)).toBeDefined();
  });

  it("promotes a node crag to a site relation when moving loose routes into it, with full undo/redo", () => {
    const cragNodeFeature: OsmNode = {
      type: "node",
      id: 5983613542,
      version: 1,
      lat: 45.2,
      lon: -72.1,
      changeset: 1,
      timestamp: "2026-01-01T00:00:00Z",
      uid: 1,
      user: "tester",
      tags: { sport: "climbing", climbing: "crag", name: "Pic aux corbeaux et Bloc" },
    };
    const r1 = makeRoute(101, "Route 1");
    const r2 = makeRoute(102, "Route 2");

    const tree = new AppDataTree({
      feature: { type: "geographic", name: "world" },
      childrenFetched: true,
      children: {
        estrie: {
          feature: { type: "geographic", name: "estrie" },
          childrenFetched: true,
          children: {
            "estrie/pic-aux-corbeaux": { feature: cragNodeFeature },
            "estrie/r1": { feature: r1 },
            "estrie/r2": { feature: r2 },
          },
        },
      },
    });
    tree.integrateNodeIntoTree(tree.root.children!["estrie"]!, "estrie", "");

    const state = new AppState(
      tree,
      { slugs: [], items: [] },
      { current: tree.root },
      new OsmUser(),
      new UndoManager(),
    );
    const moved = state.moveItemsToParent(["estrie/r1", "estrie/r2"], "estrie/pic-aux-corbeaux");
    expect(moved).toEqual(["estrie/pic-aux-corbeaux/r1", "estrie/pic-aux-corbeaux/r2"]);

    const promoted = tree.getReactiveNode("estrie/pic-aux-corbeaux")!;
    expect(promoted.feature.type).toBe("relation");
    const rel = promoted.feature as OsmRelation;
    expect(rel.tags).toMatchObject({ sport: "climbing", climbing: "crag", type: "site", site: "climbing" });
    expect(rel.members.map((m) => m.ref)).toEqual([101, 102]);
    expect(tree.getReactiveNode("estrie")!.children!["estrie/r1"]).toBeUndefined();
    expect(state.osmUser.changes.get("estrie/pic-aux-corbeaux")?.final?.type).toBe("relation");
    expect(state.osmUser.changes.has("estrie/pic-aux-corbeaux#replaced-node:5983613542")).toBe(true);
    expect(state.osmUser.changes.get("estrie/pic-aux-corbeaux#replaced-node:5983613542")?.final).toBeUndefined();

    state.undoStack.undo();
    expect(tree.getReactiveNode("estrie/pic-aux-corbeaux")!.feature.type).toBe("node");
    expect(tree.getReactiveNode("estrie/r1")).toBeDefined();
    expect(tree.getReactiveNode("estrie/r2")).toBeDefined();
    expect(state.osmUser.changes.size).toBe(0);

    state.undoStack.redo();
    expect(tree.getReactiveNode("estrie/pic-aux-corbeaux")!.feature.type).toBe("relation");
    expect((tree.getReactiveNode("estrie/pic-aux-corbeaux")!.feature as OsmRelation).members.map((m) => m.ref)).toEqual(
      [101, 102],
    );
  });

  it("keeps a way crag as a stripped member when promoting to a relation", () => {
    const cragWay: OsmWay = {
      type: "way",
      id: 700,
      version: 1,
      nodes: [1, 2, 3, 1],
      changeset: 1,
      timestamp: "2026-01-01T00:00:00Z",
      uid: 1,
      user: "tester",
      tags: { sport: "climbing", climbing: "crag", natural: "cliff", name: "Cliff" },
    };
    const r1 = makeRoute(101, "Route 1");
    const tree = new AppDataTree({
      feature: { type: "geographic", name: "world" },
      childrenFetched: true,
      children: {
        estrie: {
          feature: { type: "geographic", name: "estrie" },
          childrenFetched: true,
          children: {
            "estrie/cliff": { feature: cragWay },
            "estrie/r1": { feature: r1 },
          },
        },
      },
    });
    tree.integrateNodeIntoTree(tree.root.children!["estrie"]!, "estrie", "");

    const state = new AppState(
      tree,
      { slugs: [], items: [] },
      { current: tree.root },
      new OsmUser(),
      new UndoManager(),
    );
    state.moveItemsToParent(["estrie/r1"], "estrie/cliff");

    const rel = tree.getReactiveNode("estrie/cliff")!.feature as OsmRelation;
    expect(rel.type).toBe("relation");
    expect(rel.members).toEqual([
      { type: "way", ref: 700, role: "" },
      { type: "node", ref: 101, role: "" },
    ]);
    const keptWay = state.osmUser.changes.get("estrie/cliff#kept-way:700")?.final;
    expect(keptWay?.tags).toEqual({ natural: "cliff", name: "Cliff" });
  });

  it("applies diagnostic tag patches and clears diagnostics with undo support", () => {
    const { state, tree } = makeState();
    const s1 = "europe/france/fontainebleau/crag-a/r1";
    const route = tree.getReactiveNode(s1)!.feature as OsmNode;
    route.tags = {
      climbing: "route_bottom",
      "climbing:sport": "yes",
      name: "Tall",
      "climbing:grade:french": "6a",
      ele: "25 m",
    };

    const diagsBefore = getFeatureDiagnostics(route);
    const eleFix = diagsBefore.find((d) => d.id === "deprecated:ele")!.fixes![0]!;
    state.applyTagPatch(s1, eleFix.patch);

    expect(route.tags["climbing:length"]).toBe("25");
    expect(route.tags.ele).toBeUndefined();
    expect(getFeatureDiagnostics(route).some((d) => d.id === "deprecated:ele")).toBe(false);

    const sportFix = getFeatureDiagnostics(route).find((d) => d.id === "missing:sport")!.fixes![0]!;
    state.applyTagPatch(s1, sportFix.patch);
    expect(route.tags.sport).toBe("climbing");
    expect(getFeatureDiagnostics(route)).toEqual([]);

    state.undoStack.undo();
    state.undoStack.undo();
    expect(route.tags.ele).toBe("25 m");
    expect(route.tags.sport).toBeUndefined();
  });

  it("tracks reactive canUndo/canRedo when clearing opening hours days", () => {
    const { state, tree } = makeState();
    const s1 = "europe/france/fontainebleau/crag-a/r1";
    const node = tree.getReactiveNode(s1)!.feature as OsmNode;
    node.tags = { name: "Gym", leisure: "sports_centre", sport: "climbing", opening_hours: "Mo 10:00-22:00" };

    expect(state.undoStack.canUndo).toBe(false);
    state.undoStack.beginGroup();
    state.setTag(s1, "opening_hours", undefined);
    state.undoStack.endGroup();

    expect(node.tags.opening_hours).toBeUndefined();
    expect(state.undoStack.canUndo).toBe(true);

    state.undoStack.undo();
    expect(node.tags.opening_hours).toBe("Mo 10:00-22:00");
    expect(state.undoStack.canUndo).toBe(false);
    expect(state.undoStack.canRedo).toBe(true);

    state.undoStack.redo();
    expect(node.tags.opening_hours).toBeUndefined();
  });
});

describe("undoing and reverting a created node (issue #648)", () => {
  it("undoing a creation removes the node from every relation it was added to", () => {
    const { state, tree, cragNode } = makeState();
    // A second sector that also receives the new route as a member (e.g. a multi-sector fix)
    const other = makeRelation(202, "Crag B");
    const otherSlug = "europe/france/fontainebleau/crag-b";
    const region = tree.root.children!["europe/france/fontainebleau"]!;
    region.children![otherSlug] = { feature: other, childrenFetched: true };
    tree.integrateNodeIntoTree(region.children![otherSlug]!, otherSlug, "europe/france/fontainebleau");

    const cragSlug = "europe/france/fontainebleau/crag-a";
    state.undoStack.beginGroup();
    const newSlug = state.createRoute(cragNode, cragSlug)!;
    state.undoStack.endGroup();
    const newId = (tree.getReactiveNode(newSlug)!.feature as OsmNode).id;

    // The route is added to the other sector as well
    state.osmUser.markAsDirty(snapshot(other), otherSlug, {
      ...other,
      members: [{ type: "node", ref: newId, role: "" }],
    });
    expect(state.osmUser.changes.get(otherSlug)).toBeDefined();

    state.undoStack.undo();
    expect(tree.getReactiveNode(newSlug)).toBeUndefined();
    expect(state.osmUser.changes.has(newSlug)).toBe(false);
    // No relation keeps a member pointing at the dropped creation
    expect((cragNode.feature as OsmRelation).members.some((m) => m.ref === newId)).toBe(false);
    expect((other.members as OsmRelation["members"]).some((m) => m.ref === newId)).toBe(false);
    expect(state.osmUser.changes.has(otherSlug)).toBe(false);
  });

  it("reverting a created node from the pending edits deletes it and detaches it from relations, with undo", () => {
    const { state, tree, cragNode } = makeState();
    const cragSlug = "europe/france/fontainebleau/crag-a";
    const newSlug = state.createRoute(cragNode, cragSlug)!;
    const newId = (tree.getReactiveNode(newSlug)!.feature as OsmNode).id;
    expect(state.osmUser.changes.get(newSlug)?.initial).toBeUndefined();

    state.resetFeature(newSlug);
    // The creation never existed upstream: the whole pending entry disappears
    expect(state.osmUser.changes.has(newSlug)).toBe(false);
    expect(tree.getReactiveNode(newSlug)).toBeUndefined();
    expect((cragNode.feature as OsmRelation).members.some((m) => m.ref === newId)).toBe(false);

    // Undoing the revert brings everything back
    state.undoStack.undo();
    expect(tree.getReactiveNode(newSlug)).toBeDefined();
    expect(state.osmUser.changes.get(newSlug)?.initial).toBeUndefined();
    expect((cragNode.feature as OsmRelation).members.some((m) => m.ref === newId)).toBe(true);
  });
});

describe("reverting a created relation with created children (issue #661)", () => {
  it("reverting the created relation also reverts its created descendants, with undo", () => {
    const { state, tree, cragNode } = makeState();
    const cragSlug = "europe/france/fontainebleau/crag-a";
    // A created sector holding a created route
    state.undoStack.beginGroup();
    const areaSlug = state.createArea(cragNode, cragSlug, "New Sector")!;
    const routeSlug = state.createRoute(tree.getReactiveNode(areaSlug)!, areaSlug)!;
    state.undoStack.endGroup();
    const areaId = (tree.getReactiveNode(areaSlug)!.feature as OsmRelation).id;
    const routeId = (tree.getReactiveNode(routeSlug)!.feature as OsmNode).id;

    state.resetFeature(areaSlug);
    // The created relation and its created route are gone entirely
    expect(state.osmUser.changes.has(areaSlug)).toBe(false);
    expect(state.osmUser.changes.has(routeSlug)).toBe(false);
    expect(tree.getReactiveNode(areaSlug)).toBeUndefined();
    expect(tree.getReactiveNode(routeSlug)).toBeUndefined();
    expect((cragNode.feature as OsmRelation).members.some((m) => m.ref === areaId)).toBe(false);

    // Undoing the revert brings the whole created subtree back. resetFeature also syncs the parent
    // area kind (issue #571) and pushes a tag change on top of the revert, so undo twice.
    state.undoStack.undo();
    state.undoStack.undo();
    expect(state.osmUser.changes.get(areaSlug)?.initial).toBeUndefined();
    expect(state.osmUser.changes.get(routeSlug)?.initial).toBeUndefined();
    expect(tree.getReactiveNode(areaSlug)).toBeDefined();
    expect(tree.getReactiveNode(routeSlug)).toBeDefined();
    expect((cragNode.feature as OsmRelation).members.some((m) => m.ref === areaId)).toBe(true);
    expect((tree.getReactiveNode(areaSlug)!.feature as OsmRelation).members.some((m) => m.ref === routeId)).toBe(true);
  });

  it("upstream members of the created relation are kept, only their membership drops", () => {
    const { state, tree, cragNode } = makeState();
    const cragSlug = "europe/france/fontainebleau/crag-a";
    const areaSlug = state.createArea(cragNode, cragSlug, "New Sector")!;
    const areaNode = tree.getReactiveNode(areaSlug)!;
    // The user added the upstream route r1 to the created sector as a member
    (areaNode.feature as OsmRelation).members = [{ type: "node", ref: 101, role: "" }];
    state.createRoute(areaNode, areaSlug)!;

    state.resetFeature(areaSlug);
    // Only the creations are reverted; the upstream route stays in the tree untouched
    expect(tree.getReactiveNode("europe/france/fontainebleau/crag-a/r1")).toBeDefined();
    expect(state.osmUser.changes.has("europe/france/fontainebleau/crag-a/r1")).toBe(false);
    expect((tree.getReactiveNode("europe/france/fontainebleau/crag-a/r1")!.feature as OsmNode).tags?.name).toBe("Route 1");
  });
});
describe("cliff way sector attachment", () => {
  beforeEach(() => resetCliffWaysForTests());

  function makeCliffState() {
    const cliffWay: OsmWay = {
      type: "way",
      id: 55,
      version: 1,
      nodes: [1, 2],
      changeset: 1,
      timestamp: "",
      uid: 1,
      user: "tester",
      tags: { natural: "cliff", name: "Big Cliff" },
    };
    registerCreatedCliffWay({ way: cliffWay, nodes: [] });

    const crag = makeRelation(201, "Crag A");
    const sectorA = makeRelation(202, "Sector A");
    const sectorB = makeRelation(203, "Sector B", [{ type: "way", ref: 55, role: "" }]);

    const tree = new AppDataTree({
      feature: { type: "geographic", name: "world" },
      childrenFetched: true,
      children: {
        "europe/france/fontainebleau": {
          feature: { type: "geographic", name: "fontainebleau" },
          childrenFetched: true,
          children: {
            "europe/france/fontainebleau/crag-a": {
              feature: crag,
              childrenFetched: true,
              children: {
                "europe/france/fontainebleau/crag-a/sector-a": { feature: sectorA },
                "europe/france/fontainebleau/crag-a/sector-b": { feature: sectorB },
              },
            },
          },
        },
      },
    });
    const region = tree.root.children!["europe/france/fontainebleau"]!;
    tree.integrateNodeIntoTree(region, "europe/france/fontainebleau", "");
    const cragSlug = "europe/france/fontainebleau/crag-a";
    tree.integrateNodeIntoTree(region.children![cragSlug]!, cragSlug, "europe/france/fontainebleau");

    const state = new AppState(
      tree,
      { slugs: [cragSlug], items: [] },
      { current: tree.root },
      new OsmUser(),
      new UndoManager(),
    );
    return {
      state,
      cragSlug,
      sectorASlug: `${cragSlug}/sector-a`,
      sectorBSlug: `${cragSlug}/sector-b`,
      sectorA,
      sectorB,
      cliffWay,
    };
  }

  it("moves the cliff way to a sector, detaching it from the other sector in one undo step", () => {
    const { state, sectorASlug, sectorBSlug, sectorA, sectorB } = makeCliffState();
    state.moveCliffWayToSector("cliff/w55", sectorASlug);

    expect(sectorA.members.some((m) => m.type === "way" && m.ref === 55)).toBe(true);
    expect(sectorB.members.some((m) => m.type === "way" && m.ref === 55)).toBe(false);
    expect(state.osmUser.changes.has(sectorASlug)).toBe(true);
    expect(state.osmUser.changes.has(sectorBSlug)).toBe(true);

    state.undoStack.undo();
    expect(sectorA.members.some((m) => m.type === "way" && m.ref === 55)).toBe(false);
    expect(sectorB.members.some((m) => m.type === "way" && m.ref === 55)).toBe(true);
    expect(state.osmUser.changes.size).toBe(0);
  });

  it("detaches the cliff way from every sector of the place", () => {
    const { state, sectorB, sectorBSlug } = makeCliffState();
    state.detachCliffWayFromSectors("cliff/w55");

    expect(sectorB.members).toHaveLength(0);
    // Detaching modifies the sector relation: its member list is a pending change
    expect(state.osmUser.changes.has(sectorBSlug)).toBe(true);
    state.undoStack.undo();
    expect(sectorB.members).toEqual([{ type: "way", ref: 55, role: "" }]);
    expect(state.osmUser.changes.size).toBe(0);
  });

  it("finds the loaded relations holding the way at any depth of the place (issue #797)", () => {
    const { state, sectorBSlug } = makeCliffState();
    // A nested sub-sector holding the way: the flat place+children walk would miss it
    const subSector = makeRelation(204, "Sub-sector", [{ type: "way", ref: 55, role: "" }]);
    const sectorNode = state.tree.getReactiveNode(sectorBSlug)!;
    sectorNode.children ??= {};
    sectorNode.children[`${sectorBSlug}/sub`] = { feature: subSector };

    expect(state.cliffWayHolderSlugs(55)).toEqual([sectorBSlug, `${sectorBSlug}/sub`]);
    expect(state.cliffWayHolderSlugs(56)).toEqual([]);
  });

  it("reports a failed attach instead of silently doing nothing (issue #797)", () => {
    const { state } = makeCliffState();
    expect(state.moveCliffWayToSector("cliff/w55", "europe/france/fontainebleau/unknown")).toBe(false);
    expect(state.osmUser.changes.size).toBe(0);
    expect(state.moveCliffWayToSector("cliff/n55", "europe/france/fontainebleau/crag-a/sector-a")).toBe(false);
  });

  it("edits the tags of a cliff way through the working copy (issue #798)", async () => {
    const { state, cliffWay } = makeCliffState();

    await state.setCliffWayTag("cliff/w55", "name", "Renamed Cliff");
    expect(cliffWay.tags?.name).toBe("Renamed Cliff");
    // A created way has no baseline: the pending change is a creation (issue #798)
    expect(state.osmUser.changes.get("cliff/w55")?.initial).toBeUndefined();

    state.undoStack.undo();
    expect(cliffWay.tags?.name).toBe("Big Cliff");
    // The way creation itself stays pending: undoing the tag only restores the tag (issue #798)
    expect(state.osmUser.changes.get("cliff/w55")?.initial).toBeUndefined();

    state.undoStack.redo();
    expect(cliffWay.tags?.name).toBe("Renamed Cliff");
  });
});

describe("AppState.revertPendingChange (issue #791)", () => {
  const unloadedSlug = "europe/spain/crag-x/r9";

  it("reverts a change whose feature is not loaded in this page's tree, with undo", () => {
    const { state } = makeState();
    const feature = makeRoute(301, "Route 9");
    state.osmUser.markAsDirty(feature, unloadedSlug, { ...feature, lat: 47.5 });

    state.revertPendingChange(unloadedSlug);
    expect(state.osmUser.changes.size).toBe(0);

    // Undoing the trash restores the pending edit
    state.undoStack.undo();
    expect(state.osmUser.changes.get(unloadedSlug)).toBeDefined();
    state.undoStack.redo();
    expect(state.osmUser.changes.size).toBe(0);
  });

  it("drops a created feature absent from the tree and brings it back on undo", () => {
    const { state } = makeState();
    const created = makeRoute(302, "Route 10");
    created.id = -5;
    state.osmUser.markAsDirty(undefined, unloadedSlug, created);

    state.revertPendingChange(unloadedSlug);
    expect(state.osmUser.changes.size).toBe(0);

    state.undoStack.undo();
    expect(state.osmUser.changes.get(unloadedSlug)?.final).toMatchObject({ id: -5 });
  });

  it("still reverts loaded features through resetFeature", () => {
    const { state, tree } = makeState();
    const routeSlug = "europe/france/fontainebleau/crag-a/r1";
    state.setTag(routeSlug, "name", "Renamed");

    state.revertPendingChange(routeSlug);
    expect(state.osmUser.changes.size).toBe(0);
    expect((tree.getReactiveNode(routeSlug)!.feature as OsmNode).tags?.name).toBe("Route 1");
  });
});
