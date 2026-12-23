import { afterEach, describe, expect, it } from "vitest";
import type { OsmNode } from "osm-api";
import { movedWayNodes, moveWayNode, revertWayNodeChange, UndoableWayNodeRevert } from "./route-ways.svelte.js";
import { OsmUser } from "./network/osm.svelte.js";
import { UndoManager } from "./undo/undo-stack.js";

function makeWayNode(id: number, lat = 48.4, lon = 2.6): OsmNode {
  return { type: "node", id, version: 1, lat, lon, tags: {} } as OsmNode;
}

afterEach(() => {
  movedWayNodes.clear();
});

describe("moveWayNode (issue #375)", () => {
  it("records the first move of a way node as a pending OSM edit", () => {
    const osmUser = new OsmUser();
    const node = makeWayNode(42);
    moveWayNode(osmUser, node, { lat: 48.5, lon: 2.7 });

    const pending = movedWayNodes.get(42);
    expect(pending?.initial).toEqual(node);
    expect(pending?.final.lat).toBe(48.5);
    expect(pending?.final.lon).toBe(2.7);
    expect(osmUser.changes.get("way-node/n42")).toBeDefined();
  });

  it("merges follow-up moves of the same node, keeping the original as the diff base", () => {
    const osmUser = new OsmUser();
    const node = makeWayNode(42);
    moveWayNode(osmUser, node, { lat: 48.5, lon: 2.7 });
    moveWayNode(osmUser, node, { lat: 48.6, lon: 2.8 });

    const pending = movedWayNodes.get(42);
    expect(pending?.initial).toEqual(node);
    expect(pending?.final).toMatchObject({ lat: 48.6, lon: 2.8, version: 1 });
    // The whole drag session is a single pending edit
    expect(osmUser.changes.size).toBe(1);
  });
});

describe("revertWayNodeChange (issue #791)", () => {
  it("restores the OSM position of a moved way node and drops the pending edit", () => {
    const osmUser = new OsmUser();
    const node = makeWayNode(42);
    moveWayNode(osmUser, node, { lat: 48.5, lon: 2.7 });

    revertWayNodeChange(osmUser, "way-node/n42");
    expect(movedWayNodes.has(42)).toBe(false);
    expect(osmUser.changes.has("way-node/n42")).toBe(false);
  });

  // Trashing a pending change flows through the undo stack like every other edit (issue #678)
  it("undoes and redoes the revert from the pending-edits dialog", () => {
    const osmUser = new OsmUser();
    const node = makeWayNode(42);
    moveWayNode(osmUser, node, { lat: 48.5, lon: 2.7 });
    const undoStack = new UndoManager();

    undoStack.do(new UndoableWayNodeRevert(osmUser, "way-node/n42"));
    expect(osmUser.changes.size).toBe(0);

    // Undoing the trash brings the move and its pending change back
    undoStack.undo();
    expect(movedWayNodes.get(42)?.final).toMatchObject({ lat: 48.5, lon: 2.7 });
    expect(osmUser.changes.get("way-node/n42")).toBeDefined();

    undoStack.redo();
    expect(osmUser.changes.size).toBe(0);
  });

  it("falls back to the change entry after a reload, when the pending move is gone", () => {
    const osmUser = new OsmUser();
    const node = makeWayNode(42);
    moveWayNode(osmUser, node, { lat: 48.5, lon: 2.7 });
    movedWayNodes.clear();

    revertWayNodeChange(osmUser, "way-node/n42");
    expect(osmUser.changes.has("way-node/n42")).toBe(false);
  });
});
