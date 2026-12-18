import type { RegionCliffs } from "@bloknote/common";
import { getFeature, type OsmFeature, type OsmNode } from "osm-api";
import type { OsmUser } from "./network/osm.svelte.js";
import { SvelteMap } from "svelte/reactivity";
import type { Undoable } from "./undo/types.js";

/**
 * Pending cliff edits and cliff points created on the map (issue #55). The untouched cliffs
 * themselves come from the PMTiles vector tiles (issue #616): only the pending local edits live
 * here. They never reach the data tree or the sidebar: they only live on the map, as a background
 * the user can edit.
 */
type CliffPoint = RegionCliffs["cliffs"][number];

/** Cliff nodes created on the map but not uploaded to OSM yet, by cliff slug (`cliff/n<temp id>`) */
export const createdCliffs = new SvelteMap<string, OsmNode>();

/** Cliff nodes dragged to a new position, pending upload with the next changeset, by cliff slug */
export const movedCliffs = new SvelteMap<string, { initial: OsmNode; final: OsmNode }>();

/**
 * Bumped on every change of the pending cliff edits: the map effects redraw from this, since
 * SvelteMap values are not deeply reactive and the pending nodes mutate in place.
 */
export const cliffEdits = $state({ revision: 0 });

/**
 * Records a move of a cliff node as a pending OSM edit. The current node is fetched from the OSM
 * API (the static cliffs files carry no version), then marked dirty under a `cliff/` slug: the
 * pending edit then flows through the regular changeset submission.
 */
export async function moveCliffNode(
  osmUser: OsmUser,
  /** OSM reference of the cliff, like `n123` */
  ref: string,
  position: { lat: number; lon: number },
): Promise<void> {
  if (!ref.startsWith("n")) return;
  const slug = `cliff/${ref}`;
  const pending = movedCliffs.get(slug);
  if (pending) {
    const final = { ...pending.final, lat: position.lat, lon: position.lon };
    movedCliffs.set(slug, { ...pending, final });
    cliffEdits.revision++;
    osmUser.markAsDirty(pending.initial, slug, final);
    return;
  }
  let initial: OsmNode;
  try {
    [initial] = await getFeature("node", Number(ref.slice(1)));
  } catch (e) {
    console.warn(`Could not fetch cliff ${ref} from OSM:`, e);
    return;
  }
  if (!initial) return;
  const final = { ...initial, lat: position.lat, lon: position.lon };
  movedCliffs.set(slug, { initial, final });
  cliffEdits.revision++;
  osmUser.markAsDirty(initial, slug, final);
}

/** True when the cliff node has pending local edits or was created locally */
export function cliffIsPending(ref: string): boolean {
  return createdCliffs.has(`cliff/${ref}`) || movedCliffs.has(`cliff/${ref}`);
}

/**
 * Reverts the pending changes of a standalone cliff point: created points disappear, moved points
 * restore their OSM position. Falls back to the change entry alone after a reload, when the
 * working copies are gone (issue #473).
 */
export function revertCliffNodeChange(osmUser: OsmUser, slug: string): void {
  const created = createdCliffs.get(slug);
  if (created) {
    createdCliffs.delete(slug);
    cliffEdits.revision++;
    osmUser.markAsDirty(created, slug, undefined);
    return;
  }
  const moved = movedCliffs.get(slug);
  if (moved) {
    movedCliffs.delete(slug);
    cliffEdits.revision++;
    osmUser.markAsDirty(moved.final, slug, moved.initial);
    return;
  }
  const change = osmUser.changes.get(slug);
  if (!change) return;
  if (change.initial) osmUser.markAsDirty(change.final, slug, change.initial);
  else if (change.final) osmUser.markAsDirty(change.final, slug, undefined);
}

/**
 * One undoable revert of a standalone cliff point (issue #678): trashing it from the pending-edits
 * dialog flows through the shared undo stack, so Ctrl+Z brings the point back. The pre-revert
 * state is captured in the constructor, `do` reverts, undoing restores it.
 */
export class UndoableCliffNodeRevert implements Undoable {
  #osmUser: OsmUser;
  #slug: string;
  #created: OsmNode | undefined;
  #moved: { initial: OsmNode; final: OsmNode } | undefined;
  #change: { initial: OsmFeature | undefined; final: OsmFeature | undefined } | undefined;

  constructor(osmUser: OsmUser, slug: string) {
    this.#osmUser = osmUser;
    this.#slug = slug;
    this.#created = createdCliffs.get(slug);
    this.#moved = movedCliffs.get(slug);
    this.#change = osmUser.changes.get(slug);
  }

  do() {
    revertCliffNodeChange(this.#osmUser, this.#slug);
  }

  undo() {
    if (this.#created) {
      createdCliffs.set(this.#slug, this.#created);
      cliffEdits.revision++;
      this.#osmUser.markAsDirty(undefined, this.#slug, this.#created);
    } else if (this.#moved) {
      movedCliffs.set(this.#slug, this.#moved);
      cliffEdits.revision++;
      this.#osmUser.markAsDirty(this.#moved.initial, this.#slug, this.#moved.final);
    } else if (this.#change) {
      // markAsDirty re-mirrors the restored entry into the local database and the pending storage
      this.#osmUser.markAsDirty(this.#change.initial, this.#slug, this.#change.final);
    }
  }
}

/** Clears the pending edits (tests only) */
export function resetCliffsForTests() {
  createdCliffs.clear();
  movedCliffs.clear();
  cliffEdits.revision++;
}
