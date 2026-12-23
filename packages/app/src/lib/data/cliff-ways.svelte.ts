import { getFeatures, type OsmFeature, type OsmNode, type OsmWay } from "osm-api";
import { SvelteMap } from "svelte/reactivity";
import type { CliffPoint, Coordinates } from "@bloknote/common";
import { createTempOsmId } from "./undo/actions.js";
import type { Undoable } from "./undo/types.js";
import type { OsmUser } from "./network/osm.svelte.js";
import { snapshot } from "#lib/helpers/svelte.svelte.js";

/**
 * Cliffs and boulders mapped as OSM ways, drawn and edited on the map (issue #473). Their full
 * geometry with the node ids travels in the cliff tile properties (issues #246, #616): the app
 * never downloads cliffs from the OSM API — the ways are only fetched there when an edit needs
 * their current versions, and for the changeset upload itself.
 */
export type CliffWayKind = "cliff" | "boulder";

export interface CliffWayGeometry {
  way: OsmWay;
  /** The nodes of the way, carrying lat/lon and the version needed for edits */
  nodes: OsmNode[];
  /**
   * True when the copy was built from the static cliff tiles: it carries the geometry and the
   * node ids but no OSM versions, so an edit first fetches the way from the OSM API.
   */
  static?: boolean;
}

/** Cliff or boulder ways drawn on the map but not uploaded to OSM yet, by slug (`cliff/w<temp id>`) */
export const createdCliffWays = new SvelteMap<string, CliffWayGeometry>();

/** Working copies of the existing cliff ways fetched from OSM for the current view, by slug */
export const editedCliffWays = new SvelteMap<string, CliffWayGeometry>();

/** Cliff way nodes dragged to a new position, pending upload with the next changeset, by node id */
export const movedCliffWayNodes = new SvelteMap<number, { initial: OsmNode; final: OsmNode }>();

/**
 * Bumped on every change of the working copies and pending way-node moves: the map effects redraw
 * from this, since SvelteMap values are not deeply reactive and the copies mutate in place.
 */
export const cliffWayEdits = $state({ revision: 0 });

/** Node id -> slug of the created way holding it, so its changes can be reverted as a group */
const createdWayByNodeId = new Map<number, string>();

const geometryCache = new Map<number, Promise<CliffWayGeometry | undefined>>();
/** The geometry as fetched from OSM, kept to restore it when the changes are reverted */
const initialCliffWays = new Map<string, CliffWayGeometry>();

export function cliffWayKind(way: OsmWay): CliffWayKind {
  // `climbing=boulder` is the current tagging; `natural=rock` keeps pending edits from before
  // it classified as boulders
  return way.tags?.climbing === "boulder" || way.tags?.natural === "rock" ? "boulder" : "cliff";
}

/** Slug of a cliff or boulder way change (`cliff/w123`, `rock/w-4`) */
export function cliffWayKey(way: OsmWay): string {
  return `${cliffWayKind(way) === "boulder" ? "rock" : "cliff"}/w${way.id}`;
}

/** Slug of a cliff point change, prefixed like its way so the pairs stay together in the changes list */
function cliffNodeKey(key: string, nodeId: number): string {
  return `${key.split("/")[0]}/n${nodeId}`;
}

export function cliffWayKeyForNode(nodeId: number): string | undefined {
  return createdWayByNodeId.get(nodeId);
}

/** The working copy of a cliff or boulder way, created or fetched */
export function cliffWayEntry(key: string): CliffWayGeometry | undefined {
  return createdCliffWays.get(key) ?? editedCliffWays.get(key);
}

/** Slug of a cliff or boulder way (`cliff/w123`, `rock/w-4`), unlike tree slugs (`place/...`) */
export function isCliffWaySlug(slug: string): boolean {
  return /^(cliff|rock)\/w-?\d+$/.test(slug);
}

/** The OSM id of a cliff or boulder way (`cliff/w123`, `rock/w-4`), even before its geometry is fetched */
export function cliffWayId(key: string): number | undefined {
  const entry = cliffWayEntry(key);
  if (entry) return entry.way.id;
  if (!key.includes("/w")) return undefined;
  const id = Number(key.slice(key.indexOf("/w") + 2));
  return Number.isInteger(id) ? id : undefined;
}

/** Registers a locally created cliff/boulder way (called by {@link UndoableCliffWayCreate}.do) */
export function registerCreatedCliffWay(entry: CliffWayGeometry): string {
  const key = cliffWayKey(entry.way);
  createdCliffWays.set(key, entry);
  cliffWayEdits.revision++;
  for (const node of entry.nodes) {
    // Only the locally created nodes belong to this way's revert group: a way split from an
    // existing one also references nodes that already exist in OSM (issue #536)
    if (node.id < 0) createdWayByNodeId.set(node.id, key);
  }
  return key;
}

/** Unregisters a locally created cliff/boulder way (called by {@link UndoableCliffWayCreate}.undo) */
export function unregisterCreatedCliffWay(entry: CliffWayGeometry): void {
  const key = cliffWayKey(entry.way);
  createdCliffWays.delete(key);
  cliffWayEdits.revision++;
  for (const node of entry.nodes) {
    if (createdWayByNodeId.get(node.id) === key) createdWayByNodeId.delete(node.id);
  }
}

/**
 * Registers a working copy of a cliff way from the cliff tile properties (issues #473, #616): the
 * geometry and the node ids travel in the tiles, so the way is drawn and selectable offline. The
 * copy carries no OSM versions: {@link ensureCliffWayVersioned} fetches them from
 * the OSM API the first time the way is edited.
 */
export function registerStaticCliffWay(key: string, point: CliffPoint): void {
  if (!point.geometry || !point.nodes || point.geometry.length !== point.nodes.length) return;
  if (createdCliffWays.has(key) || editedCliffWays.has(key)) return;
  const wayId = Number(key.slice(key.indexOf("/w") + 2));
  if (!Number.isInteger(wayId)) return;
  const nodes: OsmNode[] = point.geometry.map((coords, index) => ({
    type: "node",
    id: point.nodes![index]!,
    version: 0,
    tags: {},
    changeset: 0,
    lat: coords[1]!,
    lon: coords[0]!,
    timestamp: "-1",
    uid: -1,
    user: "",
  }));
  const way: OsmWay = {
    type: "way",
    id: wayId,
    version: 0,
    tags: point.name ? { name: point.name } : {},
    changeset: 0,
    nodes: point.nodes,
    timestamp: "-1",
    uid: -1,
    user: "",
  };
  // The static geometry is the revert baseline: it matches the OSM state of the last data build
  initialCliffWays.set(key, { way: { ...way, nodes: [...way.nodes] }, nodes: nodes.map((node) => ({ ...node })) });
  editedCliffWays.set(key, { way, nodes, static: true });
  cliffWayEdits.revision++;
}

/** Fetches a cliff way with its full node geometry from the OSM API, memoized per way */
export function fetchCliffWayGeometry(wayId: number): Promise<CliffWayGeometry | undefined> {
  let pending = geometryCache.get(wayId);
  if (!pending) {
    pending = (async () => {
      try {
        const [way] = (await getFeatures("way", [wayId])) as OsmWay[];
        if (!way?.nodes || way.nodes.length < 2) return undefined;
        const nodes = (await getFeatures("node", [...new Set(way.nodes)])) as OsmNode[];
        if (nodes.length === 0) return undefined;
        const byId = new Map(nodes.map((node) => [node.id, node]));
        const ordered = way.nodes.map((id) => byId.get(id)).filter((node): node is OsmNode => node !== undefined);
        const key = cliffWayKey(way);
        const existing = editedCliffWays.get(key);
        if (!createdCliffWays.has(key) && (!existing || existing.static)) {
          // First copy wins as the revert baseline: a static copy already holds it
          if (!existing) {
            initialCliffWays.set(key, { way: { ...way, nodes: [...way.nodes] }, nodes: ordered.map((node) => ({ ...node })) });
          }
          // A static copy is upgraded in place: it gains the current OSM versions
          editedCliffWays.set(key, { way, nodes: ordered });
          cliffWayEdits.revision++;
        }
        return editedCliffWays.get(key);
      } catch {
        // Offline: retry on the next view, the failure is not memoized
        geometryCache.delete(wayId);
        return undefined;
      }
    })();
    geometryCache.set(wayId, pending);
  }
  return pending;
}

/**
 * Makes sure the working copy of a cliff way carries the current OSM versions, which an edit
 * needs: static copies (built from the cliff tiles) fetch the way from the OSM API once,
 * the first time it is edited. Created ways and already fetched ones resolve immediately.
 */
export async function ensureCliffWayVersioned(key: string): Promise<boolean> {
  const entry = cliffWayEntry(key);
  if (!entry || !entry.static) return true;
  const wayId = Number(key.slice(key.indexOf("/w") + 2));
  if (!Number.isInteger(wayId) || wayId <= 0) return false;
  const fetched = await fetchCliffWayGeometry(wayId);
  return !!fetched && !cliffWayEntry(key)?.static;
}

/** Current position of a cliff way node: the pending moves win over OSM */
function cliffWayNodePosition(node: OsmNode): [number, number] {
  const moved = movedCliffWayNodes.get(node.id);
  return moved ? [moved.final.lon, moved.final.lat] : [node.lon, node.lat];
}

/**
 * Coordinates of a cliff way, in its own order (closed for boulders, whose first node is repeated
 * at the end). A node being dragged overrides its position with the live one.
 */
export function cliffWayCoordinates(
  entry: CliffWayGeometry,
  dragging?: { nodeId: number; lon: number; lat: number },
): [number, number][] {
  const byId = new Map(entry.nodes.map((node) => [node.id, node]));
  return entry.way.nodes.map((id) => {
    if (dragging?.nodeId === id) return [dragging.lon, dragging.lat] as [number, number];
    const node = byId.get(id);
    return node ? cliffWayNodePosition(node) : ([0, 0] as [number, number]);
  });
}

/** Records a move of a cliff way node as a pending OSM edit */
export function moveCliffWayNode(osmUser: OsmUser, key: string, node: OsmNode, position: Coordinates): void {
  if (node.id < 0) {
    // Node of a locally created way: the pending creation itself carries the new position
    node.lat = position.lat;
    node.lon = position.lon;
    cliffWayEdits.revision++;
    osmUser.markAsDirty(undefined, cliffNodeKey(key, node.id), node);
    return;
  }
  const pending = movedCliffWayNodes.get(node.id);
  const initial = pending?.initial ?? node;
  const final = { ...(pending?.final ?? node), lat: position.lat, lon: position.lon };
  movedCliffWayNodes.set(node.id, { initial, final });
  cliffWayEdits.revision++;
  osmUser.markAsDirty(initial, cliffNodeKey(key, node.id), final);
}

/**
 * Inserts a new point at `index` of the way node list (0 = before the first point, way length =
 * after the last one): the node is created locally and the way is marked dirty with its new
 * member list. Existing cliff ways must have been fetched first ({@link fetchCliffWayGeometry}).
 */
export function insertCliffWayPoint(
  osmUser: OsmUser,
  key: string,
  index: number,
  position: Coordinates,
): number | undefined {
  const entry = createdCliffWays.get(key) ?? editedCliffWays.get(key);
  if (!entry) return undefined;
  const node: OsmNode = {
    type: "node",
    id: createTempOsmId(),
    version: 0,
    tags: {},
    changeset: 0,
    lat: position.lat,
    lon: position.lon,
    timestamp: "-1",
    uid: -1,
    user: "",
  };
  const at = Math.max(0, Math.min(index, entry.way.nodes.length));
  entry.way.nodes = [...entry.way.nodes.slice(0, at), node.id, ...entry.way.nodes.slice(at)];
  entry.nodes = [...entry.nodes, node];
  cliffWayEdits.revision++;
  osmUser.markAsDirty(undefined, cliffNodeKey(key, node.id), node);
  const initialWay = createdCliffWays.has(key) ? undefined : initialCliffWays.get(key)?.way;
  osmUser.markAsDirty(initialWay, key, entry.way);
  return node.id;
}

// -------------------------------------------------------------------------------------------
// Undoable cliff way edits (issue #647): the vertex moves, inserted and deleted points flow
// through the shared undo stack like every other edit, so Ctrl+Z reverts them
// -------------------------------------------------------------------------------------------

/** One undoable move of a cliff way node: a drag amends the top action instead of flooding the stack */
export class UndoableCliffWayNodeMove implements Undoable {
  #osmUser: OsmUser;
  #key: string;
  #node: OsmNode;
  #from: Coordinates;
  #to: Coordinates;

  constructor(osmUser: OsmUser, key: string, node: OsmNode, position: Coordinates) {
    this.#osmUser = osmUser;
    this.#key = key;
    this.#node = node;
    this.#to = position;
    // The position the node had before this undoable chain started: the pending move keeps the
    // original, and a created node carries it in place
    const pending = node.id < 0 ? undefined : movedCliffWayNodes.get(node.id);
    this.#from = pending ? { lat: pending.initial.lat, lon: pending.initial.lon } : { lat: node.lat, lon: node.lon };
  }

  /** Whether this action already covers the node, so a new position amends it instead of stacking */
  matches(key: string, nodeId: number): boolean {
    return this.#key === key && this.#node.id === nodeId;
  }

  /** Amends the target position of the chain: the whole drag undoes as one step */
  moveTo(position: Coordinates) {
    this.#to = position;
    this.#apply(position);
  }

  do() {
    this.#apply(this.#to);
  }

  undo() {
    this.#apply(this.#from);
  }

  #apply(position: Coordinates) {
    moveCliffWayNode(this.#osmUser, this.#key, this.#node, position);
  }
}

/** One undoable point insertion: undoing cancels the locally created node again */
export class UndoableCliffWayPointInsert implements Undoable {
  #osmUser: OsmUser;
  #key: string;
  #index: number;
  #position: Coordinates;
  #createdNodeId: number | undefined;

  constructor(osmUser: OsmUser, key: string, index: number, position: Coordinates) {
    this.#osmUser = osmUser;
    this.#key = key;
    this.#index = index;
    this.#position = position;
  }

  do() {
    this.#createdNodeId = insertCliffWayPoint(this.#osmUser, this.#key, this.#index, this.#position);
  }

  undo() {
    if (this.#createdNodeId !== undefined) {
      deleteCliffWayPoint(this.#osmUser, this.#key, this.#createdNodeId);
      this.#createdNodeId = undefined;
    }
  }
}

/** One undoable point deletion: undoing restores the node reference and its pending creation */
export class UndoableCliffWayPointDelete implements Undoable {
  #osmUser: OsmUser;
  #key: string;
  #nodeId: number;
  #wayNodes: number[] | undefined;
  #removed: OsmNode | undefined;

  constructor(osmUser: OsmUser, key: string, nodeId: number) {
    this.#osmUser = osmUser;
    this.#key = key;
    this.#nodeId = nodeId;
  }

  do() {
    const entry = createdCliffWays.get(this.#key) ?? editedCliffWays.get(this.#key);
    this.#wayNodes = entry ? [...entry.way.nodes] : undefined;
    this.#removed = entry?.nodes.find((node) => node.id === this.#nodeId);
    deleteCliffWayPoint(this.#osmUser, this.#key, this.#nodeId);
  }

  undo() {
    const entry = createdCliffWays.get(this.#key) ?? editedCliffWays.get(this.#key);
    if (!entry || !this.#wayNodes) return;
    entry.way.nodes = this.#wayNodes;
    if (this.#removed && !entry.nodes.some((node) => node.id === this.#removed!.id)) {
      entry.nodes = [...entry.nodes, this.#removed];
      if (this.#removed.id < 0) {
        // The pending creation of the locally added point comes back with it
        this.#osmUser.markAsDirty(undefined, cliffNodeKey(this.#key, this.#removed.id), this.#removed);
      }
    }
    cliffWayEdits.revision++;
    const initialWay = createdCliffWays.has(this.#key) ? undefined : initialCliffWays.get(this.#key)?.way;
    this.#osmUser.markAsDirty(initialWay, this.#key, entry.way);
  }
}

/**
 * Removes the point `nodeId` from the way node list: the node reference is dropped and the way is
 * marked dirty with its new member list (issue #473 feedback). An existing node stays in OSM
 * unreferenced (it may be shared with other ways), while a locally added point has its pending
 * creation cancelled. The shape is kept valid: at least two points for a line, three for a ring.
 */
export function deleteCliffWayPoint(osmUser: OsmUser, key: string, nodeId: number): void {
  const entry = createdCliffWays.get(key) ?? editedCliffWays.get(key);
  if (!entry) return;
  const closed = entry.way.nodes.length > 2 && entry.way.nodes[0] === entry.way.nodes.at(-1);
  const ids = closed ? entry.way.nodes.slice(0, -1) : [...entry.way.nodes];
  const at = ids.indexOf(nodeId);
  if (at === -1 || ids.length <= (closed ? 3 : 2)) return;
  ids.splice(at, 1);
  entry.way.nodes = closed ? [...ids, ids[0]!] : ids;
  const removed = entry.nodes.find((node) => node.id === nodeId);
  entry.nodes = entry.nodes.filter((node) => node.id !== nodeId);
  cliffWayEdits.revision++;
  if (removed && removed.id < 0) {
    // Cancel the pending creation of a locally added point, like the whole-way revert does
    const nodeChange = osmUser.changes.get(cliffNodeKey(key, removed.id));
    if (nodeChange?.final) osmUser.markAsDirty(nodeChange.final, cliffNodeKey(key, removed.id), undefined);
  }
  const initialWay = createdCliffWays.has(key) ? undefined : initialCliffWays.get(key)?.way;
  osmUser.markAsDirty(initialWay, key, entry.way);
}

/**
 * Reverts every pending change of a cliff or boulder way and its points: created ways disappear
 * entirely, edited ways restore the geometry fetched from OSM. Also works after a reload, when
 * the working copies are gone and only the change entries remain (issue #473).
 */
export function revertCliffWayChange(osmUser: OsmUser, key: string): void {
  const created = createdCliffWays.get(key);
  if (created) {
    unregisterCreatedCliffWay(created);
    // Only the locally created nodes have a pending creation to cancel: a way split from an
    // existing one also references nodes that stay in OSM untouched (issue #536)
    for (const node of created.nodes) {
      if (node.id < 0) osmUser.markAsDirty(node, cliffNodeKey(key, node.id), undefined);
    }
    osmUser.markAsDirty(created.way, key, undefined);
    return;
  }

  const entry = editedCliffWays.get(key);
  const change = osmUser.changes.get(key);
  const way = entry?.way ??
    (change?.final?.type === "way" ? change.final : change?.initial?.type === "way" ? change.initial : undefined);
  const nodeIds = new Set(entry?.nodes.map((node) => node.id) ?? way?.nodes ?? []);

  for (const nodeId of nodeIds) {
    if (nodeId < 0) {
      // A point added locally: cancel its pending creation
      const nodeChange = osmUser.changes.get(cliffNodeKey(key, nodeId));
      if (nodeChange?.final) osmUser.markAsDirty(nodeChange.final, cliffNodeKey(key, nodeId), undefined);
      continue;
    }
    const pending = movedCliffWayNodes.get(nodeId);
    if (pending) {
      movedCliffWayNodes.delete(nodeId);
      cliffWayEdits.revision++;
      osmUser.markAsDirty(pending.final, cliffNodeKey(key, nodeId), pending.initial);
    }
  }

  const initial = initialCliffWays.get(key);
  if (entry && initial) {
    entry.way.nodes = [...initial.way.nodes];
    entry.nodes = initial.nodes.map((node) => ({ ...node }));
    cliffWayEdits.revision++;
    if (osmUser.changes.has(key)) osmUser.markAsDirty(initial.way, key, entry.way);
  } else if (way && osmUser.changes.has(key)) {
    const final = change?.final ?? way;
    if (change?.initial) osmUser.markAsDirty(final, key, change.initial);
    else osmUser.markAsDirty(final, key, undefined);
  }
}

/**
 * One undoable whole-way revert (issue #678): trashing a cliff or boulder from the pending-edits
 * dialog flows through the shared undo stack like every other edit, so Ctrl+Z brings the trash
 * back. The pre-revert state is captured in the constructor, `do` reverts, undoing restores it.
 */
export class UndoableCliffWayRevert implements Undoable {
  #osmUser: OsmUser;
  #key: string;
  #created: CliffWayGeometry | undefined;
  #edited: { wayNodes: number[]; nodes: OsmNode[] } | undefined;
  #moved: [number, { initial: OsmNode; final: OsmNode }][] = [];
  #changes: [string, { initial: OsmFeature | undefined; final: OsmFeature | undefined }][] = [];

  constructor(osmUser: OsmUser, key: string) {
    this.#osmUser = osmUser;
    this.#key = key;
    this.#created = createdCliffWays.get(key);
    const entry = editedCliffWays.get(key);
    if (entry) this.#edited = { wayNodes: [...entry.way.nodes], nodes: entry.nodes.map((node) => ({ ...node })) };
    // The change entries the revert will touch: the same lookup as revertCliffWayChange. They are
    // deep-cloned because the revert mutates the working copies in place, and the pending `final`
    // features reference them.
    const change = osmUser.changes.get(key);
    const way = entry?.way ??
      (change?.final?.type === "way" ? change.final : change?.initial?.type === "way" ? change.initial : undefined);
    for (const nodeId of entry?.nodes.map((node) => node.id) ?? way?.nodes ?? []) {
      const pending = movedCliffWayNodes.get(nodeId);
      if (pending) this.#moved.push([nodeId, pending]);
      const nodeKey = cliffNodeKey(key, nodeId);
      const nodeChange = osmUser.changes.get(nodeKey);
      if (nodeChange) this.#changes.push([nodeKey, { initial: snapshot(nodeChange.initial), final: snapshot(nodeChange.final) }]);
    }
    if (change) this.#changes.push([key, { initial: snapshot(change.initial), final: snapshot(change.final) }]);
  }

  do() {
    revertCliffWayChange(this.#osmUser, this.#key);
  }

  undo() {
    if (this.#created) registerCreatedCliffWay(this.#created);
    const entry = editedCliffWays.get(this.#key);
    if (entry && this.#edited) {
      entry.way.nodes = [...this.#edited.wayNodes];
      entry.nodes = this.#edited.nodes.map((node) => ({ ...node }));
    }
    for (const [nodeId, pending] of this.#moved) movedCliffWayNodes.set(nodeId, pending);
    // markAsDirty re-mirrors the restored entries into the local database and the pending storage
    for (const [slug, change] of this.#changes) this.#osmUser.markAsDirty(change.initial, slug, change.final);
    cliffWayEdits.revision++;
  }
}

/**
 * One undoable tag change of a cliff or boulder way (issue #798): the ways live outside of the
 * data tree, so their tags flow through the working copy like the geometry edits do. The way must
 * have been versioned first ({@link ensureCliffWayVersioned}), so the pending change carries the
 * complete tags of the real OSM way.
 */
export class UndoableCliffWayTagChange implements Undoable {
  #osmUser: OsmUser;
  #key: string;
  #tagKey: string;
  #previous: string | undefined;
  #next: string | undefined;

  constructor(osmUser: OsmUser, key: string, tagKey: string, next: string | undefined) {
    this.#osmUser = osmUser;
    this.#key = key;
    this.#tagKey = tagKey;
    this.#previous = cliffWayEntry(key)?.way.tags?.[tagKey];
    this.#next = next;
  }

  #apply(value: string | undefined) {
    const entry = cliffWayEntry(this.#key);
    if (!entry) return;
    const before = snapshot(entry.way);
    if (value === undefined) delete entry.way.tags?.[this.#tagKey];
    else {
      entry.way.tags ??= {};
      entry.way.tags[this.#tagKey] = value;
    }
    cliffWayEdits.revision++;
    // A created way keeps no baseline: its pending change stays a creation, while an existing way
    // diffs against its full pre-edit state, so undoing the last edit drops the change again
    this.#osmUser.markAsDirty(createdCliffWays.has(this.#key) ? undefined : before, this.#key, entry.way);
  }

  do() {
    this.#apply(this.#next);
  }

  undo() {
    this.#apply(this.#previous);
  }
}

/**
 * Splits a cliff way in two at the node `nodeId` (issue #536): the first way keeps the nodes up to
 * it, the second one starts there. The selected node is duplicated (a new node is created at the
 * same position) instead of being referenced by both ways, so moving one half does not move the
 * other. The way must have been versioned first ({@link ensureCliffWayVersioned}). Closed rings
 * (boulders) cannot be split. Returns the key of the new way.
 */
export function splitCliffWayAtNode(osmUser: OsmUser, key: string, nodeId: number): string | undefined {
  const entry = createdCliffWays.get(key) ?? editedCliffWays.get(key);
  if (!entry) return undefined;
  const ids = entry.way.nodes;
  const closed = ids.length > 2 && ids[0] === ids.at(-1);
  const at = ids.indexOf(nodeId);
  // An end node would produce an empty half; a ring would need re-closing both halves
  if (closed || at === -1 || at === 0 || at === ids.length - 1) return undefined;
  const source = entry.nodes.find((node) => node.id === nodeId);
  if (!source) return undefined;

  // The duplicate carries the same position: the two halves touch but do not share the node
  const duplicate: OsmNode = { ...source, id: createTempOsmId(), version: 0, changeset: 0 };
  const secondIds = [duplicate.id, ...ids.slice(at + 1)];
  const newWay: OsmWay = {
    ...entry.way,
    id: createTempOsmId(),
    version: 0,
    changeset: 0,
    timestamp: "-1",
    nodes: secondIds,
  };

  // Locally added points moving to the new way take their pending creation with them
  const movedCreatedNodes = entry.nodes.filter(
    (node) => node.id < 0 && secondIds.includes(node.id) && node.id !== duplicate.id,
  );
  entry.way.nodes = ids.slice(0, at + 1);

  const newEntry: CliffWayGeometry = {
    way: newWay,
    nodes: [duplicate, ...entry.nodes.filter((node) => secondIds.includes(node.id) && node.id !== duplicate.id)],
  };
  entry.nodes = entry.nodes.filter((node) => !secondIds.includes(node.id) || node.id === nodeId);
  cliffWayEdits.revision++;

  const newKey = registerCreatedCliffWay(newEntry);
  for (const node of movedCreatedNodes) {
    osmUser.renameChangeSlug(cliffNodeKey(key, node.id), cliffNodeKey(newKey, node.id));
    if (createdWayByNodeId.get(node.id) === key) createdWayByNodeId.set(node.id, newKey);
  }
  osmUser.markAsDirty(undefined, cliffNodeKey(newKey, duplicate.id), duplicate);
  const initialWay = createdCliffWays.has(key) ? undefined : initialCliffWays.get(key)?.way;
  osmUser.markAsDirty(initialWay, key, entry.way);
  osmUser.markAsDirty(undefined, newKey, newWay);
  return newKey;
}

/**
 * Changes the kind of a cliff way, cliff ↔ boulder (issue #536): a boulder is a closed ring
 * carrying the attributes of the boulders created by the app (natural=stone, sport=climbing,
 * climbing=boulder), a cliff is an open line tagged natural=cliff. The working copy moves to the
 * key of its new kind, and the pending change keys of its locally created points follow. The way
 * must have been versioned first ({@link ensureCliffWayVersioned}). Returns the new key.
 */
export function changeCliffWayKind(osmUser: OsmUser, key: string, kind: CliffWayKind): string | undefined {
  const entry = createdCliffWays.get(key) ?? editedCliffWays.get(key);
  if (!entry) return undefined;
  const way = entry.way;
  if (cliffWayKind(way) === kind) return key;
  if (kind === "boulder") {
    // Close the shape: the boulder draws as a ring
    if (way.nodes.length > 2 && way.nodes[0] !== way.nodes.at(-1)) way.nodes = [...way.nodes, way.nodes[0]!];
    way.tags = { ...(way.tags ?? {}), natural: "stone", sport: "climbing", climbing: "boulder" };
  } else {
    // Reopen the ring and restore the cliff attributes
    if (way.nodes.length > 3 && way.nodes[0] === way.nodes.at(-1)) way.nodes = way.nodes.slice(0, -1);
    const tags = { ...(way.tags ?? {}) };
    delete tags.climbing;
    delete tags.sport;
    tags.natural = "cliff";
    way.tags = tags;
  }

  const newKey = cliffWayKey(way);
  if (newKey !== key) {
    const initial = initialCliffWays.get(key);
    if (initial) {
      initialCliffWays.delete(key);
      initialCliffWays.set(newKey, initial);
    }
    if (createdCliffWays.has(key)) {
      createdCliffWays.delete(key);
      createdCliffWays.set(newKey, entry);
    } else {
      editedCliffWays.delete(key);
      editedCliffWays.set(newKey, entry);
    }
    // The pending change of the way itself (creation or modification) and the pending creations
    // of its local points follow the way to its new key prefix
    osmUser.renameChangeSlug(key, newKey);
    for (const node of entry.nodes) {
      if (node.id < 0) osmUser.renameChangeSlug(cliffNodeKey(key, node.id), cliffNodeKey(newKey, node.id));
      if (createdWayByNodeId.get(node.id) === key) createdWayByNodeId.set(node.id, newKey);
    }
  }
  const initialWay = createdCliffWays.has(newKey) ? undefined : initialCliffWays.get(newKey)?.way;
  cliffWayEdits.revision++;
  osmUser.markAsDirty(initialWay, newKey, way);
  return newKey;
}

/** Clears the module caches and pending edits (tests only) */
export function resetCliffWaysForTests() {
  createdCliffWays.clear();
  editedCliffWays.clear();
  movedCliffWayNodes.clear();
  createdWayByNodeId.clear();
  geometryCache.clear();
  initialCliffWays.clear();
  cliffWayEdits.revision++;
}


