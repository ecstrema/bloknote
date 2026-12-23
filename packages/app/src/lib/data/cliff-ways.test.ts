import { describe, expect, it, beforeEach, vi } from "vitest";
import type { OsmNode } from "osm-api";
import { OsmUser } from "./network/osm.svelte.js";
import {
  cliffWayCoordinates,
  cliffWayEntry,
  changeCliffWayKind,
  cliffWayKey,
  cliffWayKind,
  createdCliffWays,
  deleteCliffWayPoint,
  editedCliffWays,
  ensureCliffWayVersioned,
  fetchCliffWayGeometry,
  insertCliffWayPoint,
  moveCliffWayNode,
  registerCreatedCliffWay,
  registerStaticCliffWay,
  resetCliffWaysForTests,
  revertCliffWayChange,
  splitCliffWayAtNode,
  UndoableCliffWayNodeMove,
  UndoableCliffWayPointDelete,
  UndoableCliffWayPointInsert,
  UndoableCliffWayRevert,
  UndoableCliffWayTagChange,
  unregisterCreatedCliffWay,
} from "./cliff-ways.svelte.js";
import { UndoableCliffWayCreate } from "./undo/actions.js";
import { UndoManager } from "./undo/undo-stack.js";
import { makeNode, makeWay } from "./test-factories.js";
import { getFeatures } from "osm-api";

vi.mock("osm-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("osm-api")>();
  return { ...actual, getFeatures: vi.fn() };
});

const a = makeNode(1, 48.4, 2.6);
const b = makeNode(2, 48.41, 2.61);
const c = makeNode(3, 48.42, 2.62);

beforeEach(() => {
  resetCliffWaysForTests();
  vi.mocked(getFeatures).mockReset();
});

describe("created cliff ways", () => {
  it("creates a cliff way with its nodes and reverts it as a whole", () => {
    const osmUser = new OsmUser();
    const undoStack = new UndoManager();
    const action = new UndoableCliffWayCreate(osmUser, "cliff", [
      { lat: 48.4, lon: 2.6 },
      { lat: 48.41, lon: 2.61 },
    ]);
    undoStack.do(action);

    const key = action.key;
    expect(key).toMatch(/^cliff\/w-\d+$/);
    const entry = createdCliffWays.get(key);
    expect(entry?.nodes).toHaveLength(2);
    expect(entry?.way.tags).toEqual({ natural: "cliff" });
    // The way and each of its nodes are pending changes
    expect(osmUser.changes.has(key)).toBe(true);
    for (const node of entry!.nodes) expect(osmUser.changes.has(`cliff/n${node.id}`)).toBe(true);

    undoStack.undo();
    expect(createdCliffWays.has(key)).toBe(false);
    expect(osmUser.changes.size).toBe(0);

    undoStack.redo();
    expect(createdCliffWays.get(key)?.way.id).toBe(entry!.way.id);
  });

  it("closes a boulder polygon on its first node", () => {
    const osmUser = new OsmUser();
    const action = new UndoableCliffWayCreate(osmUser, "boulder", [
      { lat: 48.4, lon: 2.6 },
      { lat: 48.41, lon: 2.61 },
      { lat: 48.42, lon: 2.62 },
    ]);
    action.do();

    expect(action.key).toMatch(/^rock\//);
    const entry = createdCliffWays.get(action.key)!;
    expect(entry.way.nodes).toHaveLength(4);
    expect(entry.way.nodes[0]).toBe(entry.way.nodes.at(-1));
    expect(entry.way.tags).toEqual({ natural: "stone", sport: "climbing", climbing: "boulder" });
  });

  it("classifies boulders from the current and the legacy tagging", () => {
    expect(cliffWayKind({ ...makeWay(60, [a, b]), tags: { natural: "stone", sport: "climbing", climbing: "boulder" } })).toBe(
      "boulder",
    );
    // Pending edits created before the climbing=boulder tagging still classify as boulders
    expect(cliffWayKind({ ...makeWay(61, [a, b]), tags: { natural: "rock", sport: "climbing" } })).toBe("boulder");
    expect(cliffWayKind(makeWay(62, [a, b]))).toBe("cliff");
  });
});

describe("edited cliff ways", () => {
  const mockWayFetch = () =>
    vi.mocked(getFeatures).mockImplementation((type, ids) =>
      Promise.resolve(
        type === "way"
          ? [makeWay(50, [a, b, c])]
          : ((ids as (string | number)[]).map((id) => [a, b, c].find((n) => n.id === id)!) as never),
      ),
    );

  it("fetches the full geometry of an existing cliff way", async () => {
    mockWayFetch();
    const entry = await fetchCliffWayGeometry(50);
    expect(entry?.way.id).toBe(50);
    expect(entry?.nodes.map((node) => node.id)).toEqual([1, 2, 3]);
    expect(editedCliffWays.has("cliff/w50")).toBe(true);

    // Memoized: the second call does not hit the API again
    const calls = vi.mocked(getFeatures).mock.calls.length;
    await fetchCliffWayGeometry(50);
    expect(vi.mocked(getFeatures).mock.calls.length).toBe(calls);
  });

  it("records node moves as pending changes and reverts them", async () => {
    mockWayFetch();
    const osmUser = new OsmUser();
    const entry = (await fetchCliffWayGeometry(50))!;
    moveCliffWayNode(osmUser, "cliff/w50", b, { lat: 48.5, lon: 2.7 });

    const change = osmUser.changes.get("cliff/n2");
    expect(change?.final ? (change.final as OsmNode).lat : undefined).toBe(48.5);
    expect(cliffWayCoordinates(entry)[1]).toEqual([2.7, 48.5]);

    revertCliffWayChange(osmUser, "cliff/w50");
    expect(osmUser.changes.size).toBe(0);
    expect(cliffWayCoordinates(entry)[1]).toEqual([2.61, 48.41]);
  });

  it("inserts a point and reverts the whole way to its fetched geometry", async () => {
    mockWayFetch();
    const osmUser = new OsmUser();
    const entry = (await fetchCliffWayGeometry(50))!;
    insertCliffWayPoint(osmUser, "cliff/w50", 1, { lat: 48.405, lon: 2.605 });

    expect(entry.way.nodes).toHaveLength(4);
    expect(osmUser.changes.has("cliff/w50")).toBe(true);
    // The way diff carries its changed node list: without it the change would look empty and be dropped
    const wayDiff = osmUser.getDetailedChanges().get("cliff/w50");
    expect(wayDiff && typeof wayDiff === "object" ? wayDiff.get("nodes") : undefined).toBeDefined();
    const addedNode = entry.nodes.find((node) => node.id < 0)!;
    expect(osmUser.changes.has(`cliff/n${addedNode.id}`)).toBe(true);

    revertCliffWayChange(osmUser, "cliff/w50");
    expect(entry.way.nodes).toEqual([1, 2, 3]);
    expect(osmUser.changes.size).toBe(0);
  });

  it("deletes a point, dropping its reference without deleting the shared OSM node", async () => {
    mockWayFetch();
    const osmUser = new OsmUser();
    const entry = (await fetchCliffWayGeometry(50))!;
    deleteCliffWayPoint(osmUser, "cliff/w50", 2);

    expect(entry.way.nodes).toEqual([1, 3]);
    // Only the way is a pending change: the node itself may be referenced by other OSM ways
    expect(osmUser.changes.has("cliff/w50")).toBe(true);
    expect(osmUser.changes.has("cliff/n2")).toBe(false);
  });

  it("deletes a locally added point and cancels its pending creation", async () => {
    mockWayFetch();
    const osmUser = new OsmUser();
    const entry = (await fetchCliffWayGeometry(50))!;
    insertCliffWayPoint(osmUser, "cliff/w50", 1, { lat: 48.405, lon: 2.605 });
    const addedNode = entry.nodes.find((node) => node.id < 0)!;
    expect(osmUser.changes.has(`cliff/n${addedNode.id}`)).toBe(true);

    deleteCliffWayPoint(osmUser, "cliff/w50", addedNode.id);
    expect(entry.way.nodes).toEqual([1, 2, 3]);
    expect(osmUser.changes.size).toBe(0);
  });

  // The undoable edits (issue #647): drags, insertions and deletions flow through the undo stack
  it("undoes and redoes a node move, with a whole drag amending into one step", async () => {
    mockWayFetch();
    const osmUser = new OsmUser();
    const entry = (await fetchCliffWayGeometry(50))!;
    const undoStack = new UndoManager();

    // A drag reports several positions: they amend the same undoable
    const drag = new UndoableCliffWayNodeMove(osmUser, "cliff/w50", b, { lat: 48.5, lon: 2.7 });
    undoStack.do(drag);
    drag.moveTo({ lat: 48.6, lon: 2.8 });
    drag.moveTo({ lat: 48.7, lon: 2.9 });
    expect(cliffWayCoordinates(entry)[1]).toEqual([2.9, 48.7]);

    undoStack.undo();
    expect(cliffWayCoordinates(entry)[1]).toEqual([2.61, 48.41]);
    expect(osmUser.changes.has("cliff/n2")).toBe(false);

    undoStack.redo();
    expect(cliffWayCoordinates(entry)[1]).toEqual([2.9, 48.7]);
    expect(osmUser.changes.get("cliff/n2")?.final ? ((osmUser.changes.get("cliff/n2")!.final as OsmNode).lon) : undefined).toBe(2.9);
  });

  it("undoes and redoes a point insertion", async () => {
    mockWayFetch();
    const osmUser = new OsmUser();
    const entry = (await fetchCliffWayGeometry(50))!;
    const undoStack = new UndoManager();

    const insert = new UndoableCliffWayPointInsert(osmUser, "cliff/w50", 1, { lat: 48.405, lon: 2.605 });
    undoStack.do(insert);
    expect(entry.way.nodes).toHaveLength(4);
    const addedNode = entry.nodes.find((node) => node.id < 0)!;
    expect(osmUser.changes.has(`cliff/n${addedNode.id}`)).toBe(true);

    undoStack.undo();
    expect(entry.way.nodes).toEqual([1, 2, 3]);
    expect(osmUser.changes.size).toBe(0);

    undoStack.redo();
    expect(entry.way.nodes).toHaveLength(4);
    expect(osmUser.changes.has("cliff/w50")).toBe(true);
  });

  it("undoes a point deletion, restoring the node reference", async () => {
    mockWayFetch();
    const osmUser = new OsmUser();
    const entry = (await fetchCliffWayGeometry(50))!;
    const undoStack = new UndoManager();

    const del = new UndoableCliffWayPointDelete(osmUser, "cliff/w50", 2);
    undoStack.do(del);
    expect(entry.way.nodes).toEqual([1, 3]);
    expect(osmUser.changes.has("cliff/w50")).toBe(true);

    undoStack.undo();
    expect(entry.way.nodes).toEqual([1, 2, 3]);
    expect(osmUser.changes.has("cliff/w50")).toBe(false);
  });

  it("keeps a cliff line at two points and a boulder ring at three", async () => {
    mockWayFetch();
    const osmUser = new OsmUser();
    const entry = (await fetchCliffWayGeometry(50))!;
    // A line cannot go below two points
    deleteCliffWayPoint(osmUser, "cliff/w50", 1);
    expect(entry.way.nodes).toEqual([2, 3]);
    deleteCliffWayPoint(osmUser, "cliff/w50", 2);
    expect(entry.way.nodes).toEqual([2, 3]);

    // A closed ring cannot go below three unique points
    const osmUser2 = new OsmUser();
    const action = new UndoableCliffWayCreate(osmUser2, "boulder", [
      { lat: 48.4, lon: 2.6 },
      { lat: 48.41, lon: 2.61 },
      { lat: 48.42, lon: 2.62 },
    ]);
    action.do();
    const ring = createdCliffWays.get(action.key)!;
    deleteCliffWayPoint(osmUser2, action.key, ring.nodes[0]!.id);
    expect(ring.way.nodes).toHaveLength(4);
    expect(ring.way.nodes[0]).toBe(ring.way.nodes.at(-1));
  });

  it("reverts a created way even after its working copy is gone", () => {
    const osmUser = new OsmUser();
    const action = new UndoableCliffWayCreate(osmUser, "cliff", [{ lat: 48, lon: 2 }, { lat: 48.1, lon: 2.1 }]);
    action.do();
    const key = action.key;
    // Simulate a reload: the in-memory maps are lost, only the changes remain
    unregisterCreatedCliffWay(createdCliffWays.get(key)!);
    createdCliffWays.delete(key);

    revertCliffWayChange(osmUser, key);
    expect(osmUser.changes.size).toBe(0);
  });

  it("keys created ways by their natural tag", () => {
    const osmUser = new OsmUser();
    const way = makeWay(50, [a, b]);
    registerCreatedCliffWay({ way, nodes: [a, b] });
    expect(cliffWayKey(way)).toBe("cliff/w50");
    revertCliffWayChange(osmUser, "cliff/w50");
    expect(createdCliffWays.has("cliff/w50")).toBe(false);
  });

  // Trashing a pending change flows through the undo stack like every other edit (issue #678)
  it("undoes and redoes the whole-way revert from the pending-edits dialog", async () => {
    mockWayFetch();
    const osmUser = new OsmUser();
    const entry = (await fetchCliffWayGeometry(50))!;
    const undoStack = new UndoManager();
    undoStack.do(new UndoableCliffWayNodeMove(osmUser, "cliff/w50", b, { lat: 48.5, lon: 2.7 }));
    undoStack.do(new UndoableCliffWayPointInsert(osmUser, "cliff/w50", 1, { lat: 48.405, lon: 2.605 }));
    expect(osmUser.changes.size).toBe(3);

    undoStack.do(new UndoableCliffWayRevert(osmUser, "cliff/w50"));
    expect(osmUser.changes.size).toBe(0);
    expect(entry.way.nodes).toEqual([1, 2, 3]);
    expect(cliffWayCoordinates(entry)[1]).toEqual([2.61, 48.41]);

    // Undoing the trash brings the edited geometry and the pending changes back
    undoStack.undo();
    expect(entry.way.nodes).toHaveLength(4);
    expect(cliffWayCoordinates(entry)[2]).toEqual([2.7, 48.5]);
    expect(osmUser.changes.has("cliff/n2")).toBe(true);
    expect(osmUser.changes.has("cliff/w50")).toBe(true);

    undoStack.redo();
    expect(osmUser.changes.size).toBe(0);
    expect(entry.way.nodes).toEqual([1, 2, 3]);
  });

  it("undoes trashing a created cliff way", () => {
    const osmUser = new OsmUser();
    const undoStack = new UndoManager();
    const action = new UndoableCliffWayCreate(osmUser, "cliff", [
      { lat: 48.4, lon: 2.6 },
      { lat: 48.41, lon: 2.61 },
    ]);
    undoStack.do(action);
    const key = action.key;

    undoStack.do(new UndoableCliffWayRevert(osmUser, key));
    expect(createdCliffWays.has(key)).toBe(false);
    expect(osmUser.changes.size).toBe(0);

    undoStack.undo();
    expect(createdCliffWays.has(key)).toBe(true);
    expect(osmUser.changes.has(key)).toBe(true);

    undoStack.redo();
    expect(createdCliffWays.has(key)).toBe(false);
    expect(osmUser.changes.size).toBe(0);
  });

  it("registers a static working copy from the cliff tile data and upgrades it on edit", async () => {
    const key = "cliff/w80";
    registerStaticCliffWay(key, {
      id: "w80",
      lon: 2.61,
      lat: 48.41,
      geometry: [
        [2.6, 48.4],
        [2.61, 48.41],
        [2.62, 48.42],
      ],
      nodes: [801, 802, 803],
    });
    const entry = cliffWayEntry(key)!;
    // The static copy is drawn and selectable offline, without any OSM API download
    expect(entry.static).toBe(true);
    expect(entry.way.nodes).toEqual([801, 802, 803]);
    expect(cliffWayCoordinates(entry)[1]).toEqual([2.61, 48.41]);

    // The first edit fetches the way from the OSM API once, to get the current versions
    vi.mocked(getFeatures).mockImplementation((type, ids) =>
      Promise.resolve(
        type === "way"
          ? [makeWay(80, [makeNode(801, 48.4, 2.6), makeNode(802, 48.41, 2.61), makeNode(803, 48.42, 2.62)])]
          : (((ids as number[]).map((id) => makeNode(id, 48.4, 2.6))) as never),
      ),
    );
    expect(await ensureCliffWayVersioned(key)).toBe(true);
    expect(cliffWayEntry(key)!.static).toBeUndefined();
    // The fetched node carries its OSM version, so the recorded change uploads
    expect(cliffWayEntry(key)!.nodes[0]!.version).toBe(1);
  });

  it("keeps the static copy when the OSM API is unreachable", async () => {
    const key = "cliff/w81";
    registerStaticCliffWay(key, {
      id: "w81",
      lon: 2.6,
      lat: 48.4,
      geometry: [
        [2.6, 48.4],
        [2.61, 48.41],
      ],
      nodes: [811, 812],
    });
    vi.mocked(getFeatures).mockRejectedValue(new Error("offline"));
    expect(await ensureCliffWayVersioned(key)).toBe(false);
    expect(cliffWayEntry(key)!.static).toBe(true);
  });
});

describe("splitting and re-kindling cliff ways (issue #536)", () => {
  const mockWayFetch = () =>
    vi.mocked(getFeatures).mockImplementation((type, ids) =>
      Promise.resolve(
        type === "way"
          ? [makeWay(50, [a, b, c])]
          : ((ids as (string | number)[]).map((id) => [a, b, c].find((n) => n.id === id)!) as never),
      ),
    );

  it("splits a cliff way at a node, duplicating it instead of sharing it", async () => {
    mockWayFetch();
    const osmUser = new OsmUser();
    await fetchCliffWayGeometry(50);
    const newKey = splitCliffWayAtNode(osmUser, "cliff/w50", 2);
    expect(newKey).toMatch(/^cliff\/w-\d+$/);

    // The original way keeps the nodes up to the split one, the new one starts there
    expect(cliffWayEntry("cliff/w50")!.way.nodes).toEqual([1, 2]);
    const created = createdCliffWays.get(newKey!)!;
    expect(created.way.nodes[0]).not.toBe(2);
    expect(created.way.nodes.slice(1)).toEqual([3]);
    // The duplicate sits at the same position as the selected node
    const duplicate = created.nodes.find((node) => node.id === created.way.nodes[0])!;
    expect(duplicate.lat).toBe(b.lat);
    expect(duplicate.lon).toBe(b.lon);

    // The original way is modified, the new way and its duplicate node are creations
    expect(osmUser.changes.has("cliff/w50")).toBe(true);
    expect(osmUser.changes.has(newKey!)).toBe(true);
    expect(osmUser.changes.has(`cliff/n${duplicate.id}`)).toBe(true);

    // Reverting the split restores the original way and drops the new one entirely
    revertCliffWayChange(osmUser, newKey!);
    expect(createdCliffWays.has(newKey!)).toBe(false);
    revertCliffWayChange(osmUser, "cliff/w50");
    expect(cliffWayEntry("cliff/w50")!.way.nodes).toEqual([1, 2, 3]);
    expect(osmUser.changes.size).toBe(0);
  });

  it("refuses to split at an endpoint or inside a closed ring", async () => {
    mockWayFetch();
    const osmUser = new OsmUser();
    await fetchCliffWayGeometry(50);
    expect(splitCliffWayAtNode(osmUser, "cliff/w50", 1)).toBeUndefined();
    expect(splitCliffWayAtNode(osmUser, "cliff/w50", 3)).toBeUndefined();
    expect(osmUser.changes.size).toBe(0);

    const action = new UndoableCliffWayCreate(osmUser, "boulder", [
      { lat: 48.4, lon: 2.6 },
      { lat: 48.41, lon: 2.61 },
      { lat: 48.42, lon: 2.62 },
    ]);
    action.do();
    const ring = createdCliffWays.get(action.key)!;
    expect(splitCliffWayAtNode(osmUser, action.key, ring.nodes[1]!.id)).toBeUndefined();
  });

  it("changes a cliff into a boulder, closing the ring and moving the pending changes", async () => {
    mockWayFetch();
    const osmUser = new OsmUser();
    await fetchCliffWayGeometry(50);
    insertCliffWayPoint(osmUser, "cliff/w50", 1, { lat: 48.405, lon: 2.605 });
    const addedNode = cliffWayEntry("cliff/w50")!.nodes.find((node) => node.id < 0)!;

    const newKey = changeCliffWayKind(osmUser, "cliff/w50", "boulder");
    expect(newKey).toBe("rock/w50");
    const entry = cliffWayEntry(newKey!)!;
    expect(entry.way.tags).toEqual({ natural: "stone", sport: "climbing", climbing: "boulder" });
    expect(entry.way.nodes[0]).toBe(entry.way.nodes.at(-1));
    // The old key is gone, and the pending point creation followed the way
    expect(cliffWayEntry("cliff/w50")).toBeUndefined();
    expect(osmUser.changes.has(newKey!)).toBe(true);
    expect(osmUser.changes.has(`cliff/n${addedNode.id}`)).toBe(false);
    expect(osmUser.changes.has(`rock/n${addedNode.id}`)).toBe(true);

    // And back: the ring reopens and the cliff attributes are restored
    const restoredKey = changeCliffWayKind(osmUser, newKey!, "cliff");
    expect(restoredKey).toBe("cliff/w50");
    const restored = cliffWayEntry(restoredKey!)!;
    expect(restored.way.tags).toEqual({ natural: "cliff" });
    expect(restored.way.nodes[0]).not.toBe(restored.way.nodes.at(-1));
  });
});

describe("cliff way tag changes (issue #798)", () => {
  it("edits the tags of a static way, keeping the tile baseline as the revert state", async () => {
    const key = "cliff/w90";
    registerStaticCliffWay(key, {
      id: "w90",
      lon: 2.61,
      lat: 48.41,
      name: "Old name",
      geometry: [
        [2.6, 48.4],
        [2.61, 48.41],
      ],
      nodes: [901, 902],
    });
    const entry = cliffWayEntry(key)!;
    // The static copy only carries the tile tags: the first edit fetches the full way
    vi.mocked(getFeatures).mockImplementation((type, ids) =>
      Promise.resolve(
        type === "way"
          ? [makeWay(90, [makeNode(901, 48.4, 2.6), makeNode(902, 48.41, 2.61)], { natural: "cliff", name: "Old name", source: "survey" })]
          : (((ids as number[]).map((id) => makeNode(id, 48.4, 2.6))) as never),
      ),
    );

    const osmUser = new OsmUser();
    const undoStack = new UndoManager();
    await expect(ensureCliffWayVersioned(key)).resolves.toBe(true);

    undoStack.do(new UndoableCliffWayTagChange(osmUser, key, "name", "New name"));
    expect(cliffWayEntry(key)!.way.tags).toEqual({ natural: "cliff", name: "New name", source: "survey" });
    // The diff baseline is the full pre-edit way fetched from the OSM API, not the sparse tile copy
    expect(osmUser.changes.get(key)?.initial?.tags).toEqual({ natural: "cliff", name: "Old name", source: "survey" });

    undoStack.undo();
    expect(cliffWayEntry(key)!.way.tags?.name).toBe("Old name");
    expect(osmUser.changes.has(key)).toBe(false);
  });
});
