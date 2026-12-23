import type {
  Key,
  OsmFeature,
  OsmChange,
  UploadPhase,
  UploadResult,
  OsmFeatureType,
  OsmRelation,
  OsmWay,
} from "osm-api";

// For Map.prototype.getOrInsert on runtimes that don't implement it yet
import "@bloknote/common/polyfills";

import { isLoggedIn, login, logout, uploadChangeset, getFeature as getFeatureOsm } from "osm-api";

import { getStaticIdentifier, sameRelationMember, type DataJSON, type OsmIdentifier } from "@bloknote/common";
import { asset } from "$app/paths";
import { online } from "svelte/reactivity/window";
import type { DataTree } from "#lib/types.js";
import { browser } from "$app/env";
import { SvelteMap } from "svelte/reactivity";
import type { TypedMap } from "#lib/helpers/types.js";
import { snapshot } from "#lib/helpers/svelte.svelte.js";
import { getParentSlug } from "#lib/helpers/slug.js";
import { localDb } from "#lib/data/db/local-db.svelte.js";
import type { LocalEdit } from "#lib/data/db/types.js";
import { dataClient } from "./data-client.js";
import { parsePendingEdits, serializePendingEdits } from "./pending-edits.js";
import { atproto } from "./atproto.svelte.js";

/**
 * Maps slugs to a feature diff
 *
 * A feature change is:
 * - `undefined` if the feature has been deleted
 * - an OsmFeature with:
 *   - a negative id if the feature has been created
 *   - a positive id if the feature has been modified (id hasn't changed)
 */
export type FeatureChanges = SvelteMap<string, Diff<OsmFeature | undefined>>;

export type UploadProgress = {
  phase: UploadPhase | "creating_changeset";
  step: number;
  total: number;
};

export interface RefreshedFeature {
  /** If the feature has been deleted upstream, it will be undefined */
  refreshedFeature: OsmFeature | undefined;
  refreshedTimestamp: number;
}

export function loginOsm(onLogin: () => void) {
  if (!browser) return;
  login({
    mode: "popup",
    clientId: "PhOrL2FCMUtJ5v3WrOAfVh5qdI5CIzQ6Wsf_YVpBNtg",
    redirectUrl: `${window.location.origin}${asset("osm-login.html")}`,
    scopes: ["read_prefs", "write_api"],
  }).then(onLogin);
}

/** localStorage key holding the pending edits of a previous session (issue #177) */
const PENDING_EDITS_KEY = "bloknote:pending-osm-edits";

export function logoutOsm() {
  if (browser) logout();
}

type Diff<T> = { initial: T; final: T };

/**
 * Orders created elements so that placeholder references are defined before the elements
 * referencing them: the OSM API resolves placeholder ids only forwards in the diff document, and
 * rejects the whole changeset with "Placeholder relation not found for reference ..." when an
 * element referencing a freshly created one is uploaded before it (issue #201). Elements are kept
 * in insertion order otherwise; cycles are impossible in valid OSM data, leftovers are appended.
 */
export function orderCreatedForDiffUpload(features: OsmFeature[]): OsmFeature[] {
  const identifier = (feature: OsmFeature) => getStaticIdentifier(feature.type, feature.id);
  const defined = new Set(features.map(identifier));
  const emitted = new Set<string>();
  /** True when the feature references a placeholder that is defined but not emitted yet */
  const blocked = (feature: OsmFeature) =>
    (feature.type === "relation" &&
      feature.members.some((m) => {
        if (m.ref >= 0) return false;
        const ref = getStaticIdentifier(m.type, m.ref);
        return defined.has(ref) && !emitted.has(ref);
      })) ||
    (feature.type === "way" &&
      feature.nodes.some((n) => {
        if (n >= 0) return false;
        const ref = getStaticIdentifier("node", n);
        return defined.has(ref) && !emitted.has(ref);
      }));

  const result: OsmFeature[] = [];
  let pending = [...features];
  while (pending.length > 0) {
    // One pass emits every element whose references are satisfied, then repeats for the rest
    const ready = pending.filter((f) => !blocked(f));
    if (ready.length === 0) break;
    const readySet = new Set(ready);
    pending = pending.filter((f) => !readySet.has(f));
    for (const feature of ready) {
      result.push(feature);
      emitted.add(identifier(feature));
    }
  }
  return [...result, ...pending];
}

/**
 * Remaps the temporary references of `feature` (relation members, way nodes) to the real ids
 * assigned by a changeset push (issue #475): only the created features themselves get their new
 * id in {@linkcode submitChanges}, so a relation modified to hold a freshly created member (or a
 * created relation referencing created members) would keep the stale negative ref in the tree and
 * local database until the next dataset update otherwise. Mutates `feature` and returns whether
 * anything was remapped.
 *
 * `remaps` is keyed by static identifier (`relation:-12`, `node:-34`) and holds the real id.
 * References without a remap stay untouched: they point at creations that are still pending and
 * keep their temporary id until their own changeset is pushed.
 */
export function remapTemporaryRefs(feature: OsmFeature, remaps: ReadonlyMap<string, number>): boolean {
  if (feature.type === "relation") {
    let changed = false;
    const members = feature.members.map((m) => {
      if (m.ref >= 0) return m;
      const to = remaps.get(getStaticIdentifier(m.type, m.ref));
      if (to === undefined) return m;
      changed = true;
      return { ...m, ref: to };
    });
    if (changed) feature.members = members;
    return changed;
  }
  if (feature.type === "way") {
    let changed = false;
    const nodes = feature.nodes.map((n) => {
      if (n >= 0) return n;
      const to = remaps.get(getStaticIdentifier("node", n));
      if (to === undefined) return n;
      changed = true;
      return to;
    });
    if (changed) feature.nodes = nodes;
    return changed;
  }
  return false;
}

/** Tag keys whose value differs between the two versions of a feature */
function changedTagKeys(initial: OsmFeature, final: OsmFeature): Key[] {
  const keys = new Set([...Object.keys(initial.tags || {}), ...Object.keys(final.tags || {})]) as Set<Key>;
  return [...keys].filter((key) => initial.tags?.[key] !== final.tags?.[key]);
}

export type FeatureDiff =
  | "deleted"
  | "created"
  | TypedMap<{
      tags?: Partial<Record<Key, Diff<string | undefined>>>;
      lat?: Diff<number | undefined>;
      lon?: Diff<number | undefined>;
      type?: Diff<OsmFeatureType>;
      members?: Diff<OsmRelation["members"]>;
      nodes?: Diff<OsmWay["nodes"]>;
    }>;

/**
 * Handle the interactions with OSM.
 *
 * Provides a reactive {@linkcode loggedIn} property indicating whether we are logged in with OSM.
 *
 * Whenever a feature is added, modified or deleted, set is as modified with {@linkcode setDirty}. This provides a reactive version of the modified features, that from these features, computes what has changed in the feature so it can be shown to the user. The list of changed features is then used in {@linkcode submitChanges} to send the changes back to OSM.
 */
export class OsmUser {
  /** Whether the user is currently logged in with OSM */
  loggedIn: boolean | undefined = $state();

  /** The changes currently applied by the user. Modify via {@link markAsDirty} */
  changes: FeatureChanges = new SvelteMap();

  /**
   * Elements moved to another parent (issue #728), by their current slug: the slug they come from
   * and the element. A move is no OSM change of the element itself (only of the relations it
   * left and joined), so it stays out of {@link changes} and the changeset: it only re-keys the
   * element in the local database, which must keep it after a reload. Modify via {@link recordMove}.
   */
  moves = new SvelteMap<string, { from: string; feature: OsmFeature }>();

  /** The last value this tab wrote to the pending edits storage, to ignore its own echo */
  #lastPersisted?: string;

  // TODO: we might want to stage some changes so the user can choose which changes to submit at a time.

  submitting: false | UploadProgress = $state(false);
  /** Reactive revision incremented after local database mirrors finish, so derived data refreshes after edits. */
  statsRevision = $state(0);

  /** When items are refreshed, this saves the new value, or indicates that it is pending. */
  refreshedFeatureStates: Record<OsmIdentifier, RefreshedFeature | "pending"> = $state({});

  constructor() {
    // The local database holds the dataset plus exactly these edits (the latest instance's: the
    // app has one, tests make their own)
    localDb.pendingEdits = () => this.#localEdits();
    $effect.root(() => {
      this.loggedIn = isLoggedIn();

      // Pending edits survive page reloads (issue #177): the changes map is restored from
      // localStorage, and rewritten whenever it changes. The undo stack is not persisted.
      this.#restorePersistedChanges();
      if (browser) {
        $effect(() => this.#persistChanges());
        // The edits are shared among tabs (issue #728): another tab's edit replaces the pending
        // edits here right away, so a push never sends a stale list, and the tab reloads as soon
        // as it is used again, rebuilding its tree, map and undo stack from them
        let stale = false;
        window.addEventListener("storage", (event) => {
          if (event.key !== PENDING_EDITS_KEY || event.newValue === this.#lastPersisted) return;
          this.#restorePersistedChanges();
          stale = true;
          if (document.hasFocus()) location.reload();
        });
        const reloadIfStale = () => stale && document.visibilityState === "visible" && location.reload();
        window.addEventListener("focus", reloadIfStale);
        document.addEventListener("visibilitychange", reloadIfStale);
      }
    });
  }

  /**
   * Restores the pending edits saved by a previous session into {@link changes}. Locally created
   * features (negative temporary ids) are also re-registered in the data client and re-attached to
   * their locally created parent, so they resolve like dataset elements on every page (children
   * lists, map, ticks matching) until they are pushed to OSM.
   */
  #restorePersistedChanges() {
    if (!browser) return;
    const raw = localStorage.getItem(PENDING_EDITS_KEY);
    this.#lastPersisted = raw ?? undefined;
    const stored = parsePendingEdits(raw);
    if (!stored) return;
    this.changes.clear();
    this.moves.clear();
    for (const [slug, from, feature] of stored.moves) this.moves.set(slug, { from, feature });
    const createdNodes = new Map<string, DataTree>();
    for (const [slug, initial, final] of stored.changes) {
      if (initial === undefined && final && final.id < 0) {
        const node = { feature: final } as DataTree;
        createdNodes.set(slug, node);
      }
      this.changes.set(slug, { initial, final });
    }
    for (const [slug, node] of createdNodes) {
      // Re-attach created children to their locally created parent: the dataset does not know
      // either of them, so the hierarchy must be rebuilt from the slugs
      const parentSlug = getParentSlug(slug);
      const parentNode = parentSlug !== undefined ? createdNodes.get(parentSlug) : undefined;
      if (parentNode) {
        parentNode.children ??= {};
        parentNode.children[slug] = node;
      }
      dataClient.registerLocalNode(slug, node);
    }
  }

  /**
   * The pending edits of these slugs (all by default), as the local database applies them: the
   * moved elements leave their original slug first, then every element is written at its slug
   */
  #localEdits(slugs: Iterable<string> = new Set([...this.moves.keys(), ...this.changes.keys()])): LocalEdit[] {
    const list = [...slugs];
    const ref = (element: OsmFeature) => `${element.type}-${element.id}`;
    const leaving = list.flatMap((slug) => {
      const move = this.moves.get(slug);
      return move ? [[move.from, null, ref(move.feature)] as LocalEdit] : [];
    });
    const written = list.flatMap((slug) => {
      const change = this.changes.get(slug);
      if (!change) {
        const move = this.moves.get(slug);
        return move ? [[slug, snapshot(move.feature), ref(move.feature)] as LocalEdit] : [];
      }
      const element = change.final ?? change.initial;
      return element ? [[slug, change.final ? snapshot(change.final) : null, ref(element)] as LocalEdit] : [];
    });
    return [...leaving, ...written];
  }

  /**
   * Records that the element at `fromSlug` now lives at `toSlug` (issue #728): its pending change
   * follows it, and the move is kept for the local database. Moving it back drops the move.
   */
  recordMove(fromSlug: string, toSlug: string, feature: DataJSON) {
    if (fromSlug === toSlug) return;
    this.renameChangeSlug(fromSlug, toSlug);
    const from = this.moves.get(fromSlug)?.from ?? fromSlug;
    this.moves.delete(fromSlug);
    if (from !== toSlug && feature.type !== "geographic") this.moves.set(toSlug, { from, feature: snapshot(feature) as OsmFeature });
  }

  /**
   * Drops every pending edit: the local database goes back to the dataset, and the page reloads
   * so the tree, the map and the undo stack are rebuilt from it, as before any edit
   */
  async discardAll() {
    this.changes.clear();
    this.moves.clear();
    localStorage.setItem(PENDING_EDITS_KEY, serializePendingEdits([], []));
    if (localDb.ready) await localDb.syncLocalEdits();
    location.reload();
  }

  /** Writes the whole changes map to localStorage. The undo stack is not persisted. */
  #persistChanges() {
    // Iterating subscribes this effect to the map version: markAsDirty always sets or deletes
    // entries, so every edit flows through here
    for (const change of this.changes.values()) void change;
    for (const move of this.moves.values()) void move;
    try {
      this.#lastPersisted = serializePendingEdits(this.changes, this.moves);
      localStorage.setItem(PENDING_EDITS_KEY, this.#lastPersisted);
    } catch {
      // Storage full or unavailable: the edits only live in memory
    }
  }

  /**
   * Mark a specific feature as having been modified. This calculates whether the feature has been modified, in total since the last push to osm.
   *
   * The `featureBeforeChange` param should be provided with {@linkcode snapshot}, so we get a deep clone.
   *
   * @param featureAfterChange is only used locally, so it doesn't need to be snapshotted (deep cloned)
   */
  markAsDirty(
    featureBeforeChange: OsmFeature | undefined,
    beforeSlug: string,
    featureAfterChange: OsmFeature | undefined,
    afterSlug = beforeSlug,
  ) {
    if (featureBeforeChange === undefined && featureAfterChange === undefined) {
      console.warn("Attempting to create new feature, but new feature is undefined");
      return;
    }

    // The feature slug has changed, so it needs two entries in the changes map.
    // One indicating the deletion of the first entry, and one indicating the creation of the second entry.
    if (beforeSlug !== afterSlug) {
      this.markAsDirty(featureBeforeChange, beforeSlug, undefined);
      this.markAsDirty(undefined, afterSlug, featureAfterChange);
      return;
    }

    // We can then only process beforeSlug, since afterSlug is the same as beforeSlug
    const slug = beforeSlug;
    const mirror = featureAfterChange
      ? localDb.upsertElement(slug, snapshot(featureAfterChange))
      : localDb.deleteElement(slug);
    void mirror
      .then(() => this.statsRevision++)
      .catch((error) => console.error("Failed to mirror an OSM edit into the local database", error));
    if (this.changes.has(slug)) {
      const original = this.changes.get(slug)!.initial;
      if (original === undefined && featureAfterChange === undefined) {
        this.changes.delete(slug);
        return;
      }
      // Compute diff with original and new, to see if there are still changes. Else, remove the dirtyFlag
      const diff = this.#diff(original, featureAfterChange);
      if (typeof diff === "object" && diff.size === 0) {
        // no changes anymore, remove from changes
        this.changes.delete(slug);
        return;
      }

      // Keep the original initial value, but update the final value to the new one
      this.changes.set(slug, {
        initial: original,
        final: featureAfterChange,
      });
      return;
    }

    this.changes.set(slug, { initial: featureBeforeChange, final: featureAfterChange });
  }

  renameChangeSlug(oldSlug: string, newSlug: string) {
    if (oldSlug === newSlug) return;
    const existing = this.changes.get(oldSlug);
    if (!existing) return;
    this.changes.delete(oldSlug);
    this.changes.set(newSlug, existing);
  }

  getDetailedChanges(): Map<string, FeatureDiff> {
    const changesMap = new Map<string, FeatureDiff>();
    for (const [slug, { initial, final }] of this.changes) {
      const diff = this.#diff(initial, final);
      if (diff) changesMap.set(slug, diff);
    }
    return changesMap;
  }

  #diff(initial: OsmFeature | undefined, final: OsmFeature | undefined): FeatureDiff | undefined {
    if (!initial) {
      if (!final) {
        console.warn("diffing osmfeatures which are both undefined");
        return undefined;
      }
      return "created";
    }

    if (!final) return "deleted";

    const res: FeatureDiff = new Map();

    if (initial.type !== final.type) res.set("type", { initial: initial.type, final: final.type });
    if (
      initial.type === "relation" &&
      final.type === "relation" &&
      !sameRelationMembers(initial.members, final.members)
    ) {
      res.set("members", { initial: initial.members, final: final.members });
    }
    if (initial.type === "way" && final.type === "way" && !sameWayNodes(initial.nodes, final.nodes)) {
      res.set("nodes", { initial: initial.nodes, final: final.nodes });
    }
    // @ts-expect-error This is only valid for nodes, but will work for all types
    if (initial.lat !== final.lat) res.set("lat", { initial: initial.lat, final: final.lat });
    // @ts-expect-error This is only valid for nodes, but will work for all types
    if (initial.lon !== final.lon) res.set("lon", { initial: initial.lon, final: final.lon });

    for (const key of changedTagKeys(initial, final)) {
      const tags = res.getOrInsert("tags", {});
      tags![key] = { initial: initial.tags?.[key], final: final.tags?.[key] };
    }

    return res;
  }

  login() {
    if (!browser || this.loggedIn) return;
    loginOsm(() => {
      this.loggedIn = isLoggedIn();
    });
  }

  logout() {
    if (!browser) return;
    logoutOsm();
    this.loggedIn = isLoggedIn();
  }

  #buildOsmChangeset(only?: Set<string>): {
    changeset: OsmChange;
    mapIdToCreatedFeature: Record<string, OsmFeature>;
    mapIdToModifiedFeature: Record<string, OsmFeature>;
  } {
    const changeset: OsmChange = {
      create: [],
      modify: [],
      delete: [],
    };

    const mapIdToCreatedFeature: Record<string, OsmFeature> = {};
    const mapIdToModifiedFeature: Record<string, OsmFeature> = {};

    for (const [slug, { initial, final }] of this.changes) {
      // Only the changes picked in the review dialog go into this changeset (issue #400); the
      // rest stay pending. A created relation picked while its created members are left out
      // loses those members in this push (stale members are dropped below) — they arrive with
      // the later push of the member itself.
      if (only && !only.has(slug)) continue;
      if (final === undefined) {
        if (!initial) {
          console.warn("diffing osmfeatures which are both undefined");
          continue;
        }
        // Features created locally (placeholder id) that were deleted again never existed
        // upstream. Uploading a delete for a placeholder id makes the whole diff fail.
        if (initial.id < 0) continue;
        changeset.delete.push(initial);
      } else if (final.id < 0) {
        changeset.create.push(final);
        mapIdToCreatedFeature[getStaticIdentifier(final.type, final.id)] = final;
      } else if (final.id > 0) {
        changeset.modify.push(final);
        mapIdToModifiedFeature[getStaticIdentifier(final.type, final.id)] = final;
      }
    }

    // A created relation or way may reference placeholder members/nodes that are not part of
    // this diff (e.g. they were created and deleted again before upload). The OSM API rejects
    // the whole changeset in that case ("Placeholder relation not found for reference ..."), so
    // drop these stale references before uploading. A created way left without enough nodes is
    // dropped entirely, it could not be uploaded anyway.
    const createdRefs = new Set(changeset.create.map((f) => getStaticIdentifier(f.type, f.id)));
    const dropStaleRefs = (feature: OsmFeature): OsmFeature | undefined => {
      if (feature.type === "relation") {
        const members = feature.members.filter((m) => m.ref > 0 || createdRefs.has(getStaticIdentifier(m.type, m.ref)));
        return members.length === feature.members.length ? feature : { ...feature, members };
      }
      if (feature.type === "way") {
        const nodes = feature.nodes.filter((n) => n > 0 || createdRefs.has(getStaticIdentifier("node", n)));
        if (nodes.length < 2) return undefined;
        return nodes.length === feature.nodes.length ? feature : { ...feature, nodes };
      }
      return feature;
    };
    changeset.create = changeset.create.map(dropStaleRefs).filter((f): f is OsmFeature => f !== undefined);
    changeset.modify = changeset.modify.map(dropStaleRefs).filter((f): f is OsmFeature => f !== undefined);

    // The OSM API resolves placeholder ids only forwards in the diff document: an element
    // referencing a placeholder must be defined before it ("Placeholder relation not found for
    // reference ..." otherwise). Creations sit in the changes map in the order they were made —
    // e.g. a crag relation before the sector created inside it — so they are sorted topologically.
    changeset.create = orderCreatedForDiffUpload(changeset.create);

    return {
      changeset,
      mapIdToCreatedFeature,
      mapIdToModifiedFeature,
    };
  }

  async submitChanges(comment: string, only?: Set<string>) {
    if (!browser || !online.current || this.submitting || !this.loggedIn || this.changes.size === 0) {
      return;
    }

    this.submitting = { phase: "creating_changeset", step: 0, total: 1 };
    const { changeset, mapIdToCreatedFeature, mapIdToModifiedFeature } = this.#buildOsmChangeset(only);

    try {
      const result = await uploadChangeset(
        {
          comment: comment || "Edit from Bloknote",
          created_by: "Bloknote",
          // Attribution tags so mappers and tools can trace the edits back to Bloknote (issue #393)
          hashtags: "#bloknote",
          url: "https://bloknote.org/",
        },
        changeset,
        {
          onProgress: (progress) => {
            this.submitting = progress;
          },
        },
      );

      const idRemaps: { type: OsmFeatureType; from: number; to: number }[] = [];
      for (const changesetId in result) {
        const changesetDiff: UploadResult[0] = result[changesetId]!;
        for (const [featureType, featureDiff] of Object.entries(changesetDiff.diffResult)) {
          for (const oldId in featureDiff) {
            // The diff result keys are strings (XML attributes): the temporary id for created
            // elements, and the real id for modified or deleted ones
            const from = Number(oldId);
            if (!Number.isInteger(from)) continue;
            const { newId, newVersion } = featureDiff[oldId]!;
            if (from < 0) {
              const feature = mapIdToCreatedFeature[getStaticIdentifier(featureType as OsmFeatureType, from)];
              if (!feature) {
                console.warn(
                  "Could not find uploaded feature to update with new id and version. This should not happen.",
                  featureType,
                  oldId,
                  newId,
                  newVersion,
                );
                continue;
              }
              feature.id = newId;
              feature.version = newVersion;
              idRemaps.push({ type: featureType as OsmFeatureType, from, to: newId });
            } else if (Number.isInteger(newVersion) && newVersion > 0) {
              // Modified elements keep their id: only the version moves forward, so subsequent
              // edits of the same feature are uploaded with the right version (issue #207)
              const feature = mapIdToModifiedFeature[getStaticIdentifier(featureType as OsmFeatureType, from)];
              if (feature) feature.version = newVersion;
            }
          }
        }
      }
      // Created elements have their real OSM ids now: remap the references other features hold
      // to them (relation members, way node lists) so the tree and the local database mirror stop
      // showing the stale temporary ids after the push (issue #475). Modified features whose
      // references changed are re-mirrored into the database; created ones are re-mirrored by
      // syncLocalNodesToDb below.
      const remaps = new Map(idRemaps.map((r) => [getStaticIdentifier(r.type, r.from), r.to]));
      if (remaps.size > 0) {
        for (const [slug, { final }] of this.changes) {
          if (final && remapTemporaryRefs(final, remaps)) {
            void localDb.upsertElement(slug, snapshot(final)).catch((error) => {
              console.error("Failed to re-mirror an OSM edit after the push", error);
            });
          }
        }
      }
      // Only the submitted changes are dropped: the ones left unchecked stay pending for a
      // separate changeset (issue #400). The pushed ones become the local dataset rows, or the
      // next sync would put the pre-push rows back until the dataset catches up.
      // The moves go with the push: the relations they changed are pushed with it, or they were
      // moves OSM does not record at all.
      const pushed = [...this.changes.keys()].filter((slug) => !only || only.has(slug));
      void localDb.acceptLocalEdits(this.#localEdits(new Set([...this.moves.keys(), ...pushed]))).catch((error) => {
        console.error("Failed to keep the pushed edits in the local database", error);
      });
      for (const slug of pushed) this.changes.delete(slug);
      this.moves.clear();
      // Created elements have their real OSM ids now: the local database mirror is refreshed
      // (the ticks list resolves against it) and the ticks pointing at the temporary ids are
      // updated on the PDS — they could not reference the elements before the push (issue #154)
      dataClient.syncLocalNodesToDb();
      void atproto.remapTickSubjects(idRemaps);
    } finally {
      this.submitting = false;
    }
  }

  /** Integrate the final feature into initial, in a shallow fashion, so the item keeps its reactive properties. */
  #shallowIntegrateChanges(initial: OsmFeature, final: OsmFeature) {
    if (initial.type !== final.type) initial.type = final.type;
    if (initial.type === "relation" && final.type === "relation") {
      initial.members = snapshot(final.members);
    }
    // @ts-expect-error This is only valid for nodes, but will work for all types
    if (initial.lat !== final.lat) initial.lat = final.lat;
    // @ts-expect-error This is only valid for nodes, but will work for all types
    if (initial.lon !== final.lon) initial.lon = final.lon;

    for (const key of changedTagKeys(initial, final)) {
      initial.tags ??= {};
      const finalVal = final.tags?.[key];
      if (finalVal === undefined) {
        delete initial.tags[key];
      } else {
        initial.tags[key] = finalVal;
      }
    }
  }

  /** Updates local final and initial to contain the upstream changes. */
  #integrateUnconflictedChanges(
    localInitial: OsmFeature | undefined,
    localFinal: OsmFeature | undefined,
    upstream: OsmFeature,
  ) {
    if (!localFinal) {
      if (!upstream || !localInitial) return;
      this.#shallowIntegrateChanges(localInitial, upstream);
      return;
    }

    // If localInitial is undefined, the feature was created locally and won't have an upstream counterpart yet.
    if (!localInitial) return;

    const localDiff = this.#diff(localInitial, localFinal);
    const upstreamDiff = this.#diff(localInitial, upstream);

    if (upstreamDiff === "deleted") {
      console.warn("Feature has been deleted upstream, but has local changes. Not applying upstream deletion.");
      return;
    }

    if (
      !upstreamDiff ||
      upstreamDiff === "created" ||
      !localDiff ||
      localDiff === "created" ||
      localDiff === "deleted"
    ) {
      return;
    }

    const integrateProperty = (property: "lat" | "lon" | "type") => {
      const upstreamValue = upstreamDiff.get(property);
      if (upstreamValue) {
        const localValue = localDiff.get(property);
        if (!localValue || localValue.final === upstreamValue.final) {
          // @ts-expect-error This is only valid for nodes, but will work for all types
          localFinal[property] = upstreamValue.final;
        } else {
          console.warn(`Feature ${property} has changed upstream and locally. Keeping local.`);
        }
      }
    };

    integrateProperty("type");
    integrateProperty("lat");
    integrateProperty("lon");

    const upstreamMembers = upstreamDiff.get("members");
    if (upstreamMembers && localFinal.type === "relation") {
      const localMembers = localDiff.get("members");
      if (!localMembers || sameRelationMembers(localMembers.final, upstreamMembers.final)) {
        localFinal.members = snapshot(upstreamMembers.final);
      } else {
        console.warn("Relation members changed upstream and locally. Keeping local.");
      }
    }

    const upstreamTags = upstreamDiff.get("tags");

    if (upstreamTags) {
      const integrateTag = (key: Key) => {
        const upstreamChange = upstreamTags[key];
        if (upstreamChange) {
          const localChange = localDiff.get("tags")?.[key];
          if (!localChange || localChange.final === upstreamChange.final) {
            localFinal.tags ??= {};
            if (upstreamChange.final === undefined) {
              delete localFinal.tags[key];
            } else {
              localFinal.tags[key] = upstreamChange.final;
            }
          } else {
            console.warn(`Tag '${key}' modified upstream and locally. Keeping local.`);
          }
        }
      };

      for (const key of Object.keys(upstreamTags || {}) as Key[]) {
        integrateTag(key);
      }
    }

    // Advance the local base state to strictly mirror the new upstream reality.
    // This ensures that getDetailedChanges() accurately diffs against the latest OSM data.
    this.#shallowIntegrateChanges(localInitial, upstream);
  }

  /** Gets the item as it currently is in OSM, and replace the current item in place, if it has no changes. This way, even if the data has changed since it was downloaded, it will be updated in place with this. */
  async refreshItem(item: DataTree<OsmFeature>, slug?: string) {
    // do not refresh if the user is offline, since we cannot fetch the feature from OSM
    if (!browser || !online.current) return;

    const feature = item.feature;
    // Locally created features have a negative temporary id and do not exist on OSM yet
    if (feature.id < 0) return;

    const identifier = getStaticIdentifier(feature.type, feature.id);

    if (this.refreshedFeatureStates[identifier]) {
      const refreshedState = this.refreshedFeatureStates[identifier];
      if (refreshedState === "pending") return;

      const timeSinceLastRefresh = Date.now() - refreshedState.refreshedTimestamp;
      // If the feature has been refreshed in the last 5 minutes, we don't need to refresh it again
      if (timeSinceLastRefresh < 5 * 60 * 1000) return;
    }

    this.refreshedFeatureStates[identifier] = "pending";

    let refreshedFeature: OsmFeature;
    try {
      [refreshedFeature] = await getFeatureOsm(item.feature.type, item.feature.id);
    } catch (error) {
      console.error("Error refreshing feature from OSM:", error);
      this.refreshedFeatureStates[identifier] = {
        refreshedFeature: undefined,
        refreshedTimestamp: Date.now(),
      };
      return;
    }

    this.refreshedFeatureStates[identifier] = {
      refreshedFeature,
      refreshedTimestamp: Date.now(),
    };

    // If the feature has been modified locally, we don't want to overwrite it with the refreshed version from OSM.
    // Instead, we compute the diff between the refreshed version and the current version, and integrate whatever is not in conflict with the current version.
    const changeKey = slug && this.changes.has(slug) ? slug : this.changes.has(identifier) ? identifier : undefined;
    if (changeKey) {
      const { initial, final } = this.changes.get(changeKey)!;

      this.#integrateUnconflictedChanges(initial, final, refreshedFeature);
      return;
    }

    // A newer upstream version means the downloaded dataset is stale: suggest a full refresh.
    if (upstreamIsNewer(item.feature, refreshedFeature)) localDb.markUpstreamChanged();

    // The OSM API response carries no `center` (a static-API addition for relations): keep the one
    // the dataset carried, so the place keeps its position and the map still zooms to it — the
    // refreshed feature otherwise replaced the tree feature and dropped the coordinates, leaving
    // the map on the world view on a fresh opening of the map tab (issue #795)
    const refreshed = refreshedFeature as OsmFeature & { center?: { lat: number; lon: number } };
    const center = (item.feature as { center?: { lat: number; lon: number } }).center;
    if (center && refreshed.center === undefined) refreshed.center = center;
    item.feature = refreshed;
  }
}

/**
 * True when `upstream` comes from a newer OSM edit than the locally cached feature.
 * Both carry the OSM object version, so a strict comparison detects any upstream modification,
 * even when the tags happen to be identical.
 */
function upstreamIsNewer(cached: OsmFeature, upstream: OsmFeature): boolean {
  if (Number.isFinite(cached.version) && Number.isFinite(upstream.version)) {
    return upstream.version > cached.version;
  }
  // Fallback for features without version metadata: compare the content
  const cachedTags = Object.entries(cached.tags ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const upstreamTags = Object.entries(upstream.tags ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (JSON.stringify(cachedTags) !== JSON.stringify(upstreamTags)) return true;
  if ("lat" in upstream && upstream.lat !== undefined) {
    const cachedNode = cached as typeof upstream;
    if (cachedNode.lat !== upstream.lat || cachedNode.lon !== upstream.lon) return true;
  }
  return false;
}

function sameRelationMembers(a: OsmRelation["members"], b: OsmRelation["members"]): boolean {
  return a.length === b.length && a.every((member, index) => sameRelationMember(member, b[index]!));
}

function sameWayNodes(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}
