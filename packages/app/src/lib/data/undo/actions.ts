import { getStaticIdentifier } from "@bloknote/common";
import type { DataTree } from "#lib/types.js";
import type { Key, OsmFeature, OsmNode, OsmRelation, OsmWay } from "osm-api";
import type { Undoable } from "./types";
import type { OsmUser } from "../network/osm.svelte";
import { snapshot } from "#lib/helpers/svelte.svelte.js";
import { reversed } from "#lib/helpers/iterators.js";
import { dataClient } from "../network/data-client.js";
import type { AppDataTree } from "../app-data-tree.svelte.js";
import { getCoordinates } from "@bloknote/osm-climbing";
import type { Coordinates } from "@bloknote/common";
import { registerCreatedCliffWay, unregisterCreatedCliffWay } from "../cliff-ways.svelte.js";
import { getParentSlug } from "#lib/helpers/slug.js";

/** An undoable action can be done and undone. */
class OsmUndoable {
  osmUser: OsmUser;
  constructor(osmUser: OsmUser) {
    this.osmUser = osmUser;
  }
}

/**
 * An undoable for editing a single osm tag from an element.
 * Set the value to undefined to delete the tag.
 */
export class UndoableTagChange extends OsmUndoable implements Undoable {
  previousValue: string | undefined;
  newValue: string | undefined;
  tagKey: Key;
  targetFeature: OsmFeature;
  targetFeatureSlug: string;

  constructor(
    osmUser: OsmUser,
    targetFeature: OsmFeature,
    targetFeatureSlug: string,
    tagKey: Key,
    newValue: string | undefined,
  ) {
    super(osmUser);
    this.targetFeature = targetFeature;
    this.targetFeatureSlug = targetFeatureSlug;
    this.tagKey = tagKey;
    this.newValue = newValue;
    this.previousValue = targetFeature.tags?.[tagKey];
  }

  do() {
    if (this.previousValue === this.newValue) return;

    const featureBefore = snapshot(this.targetFeature);

    if (this.newValue === undefined) {
      delete this.targetFeature.tags?.[this.tagKey];
    } else {
      this.targetFeature.tags ??= {};
      this.targetFeature.tags[this.tagKey] = this.newValue;
    }

    this.osmUser.markAsDirty(featureBefore, this.targetFeatureSlug, this.targetFeature);
  }

  undo() {
    const featureBefore = snapshot(this.targetFeature);

    if (this.previousValue === undefined) {
      delete this.targetFeature.tags?.[this.tagKey];
    } else {
      this.targetFeature.tags ??= {};
      this.targetFeature.tags[this.tagKey] = this.previousValue;
    }

    this.osmUser.markAsDirty(featureBefore, this.targetFeatureSlug, this.targetFeature);
  }
}

/** An undoable for moving a node. */
export class UndoableMove extends OsmUndoable implements Undoable {
  previous: { lat: number; lon: number };

  constructor(
    osmUser: OsmUser,
    private targetFeature: OsmNode,
    private targetFeatureSlug: string,
    private next: { lat: number; lon: number },
  ) {
    super(osmUser);
    this.previous = { lat: targetFeature.lat, lon: targetFeature.lon };
  }

  #set(position: { lat: number; lon: number }) {
    const featureBefore = snapshot(this.targetFeature);
    this.targetFeature.lat = position.lat;
    this.targetFeature.lon = position.lon;
    this.osmUser.markAsDirty(featureBefore, this.targetFeatureSlug, this.targetFeature);
  }

  do() {
    this.#set(this.next);
  }

  undo() {
    this.#set(this.previous);
  }
}

/** Reorder the members of an OSM relation. */
export class UndoableRelationMembersSet extends OsmUndoable implements Undoable {
  previous: OsmRelation["members"];

  constructor(
    osmUser: OsmUser,
    private item: DataTree<OsmRelation>,
    private featureSlug: string,
    private next: OsmRelation["members"],
  ) {
    super(osmUser);
    this.previous = snapshot(item.feature.members);
  }

  #set(members: OsmRelation["members"]) {
    const featureBefore = snapshot(this.item.feature);
    this.item.feature.members = snapshot(members);
    this.osmUser.markAsDirty(featureBefore, this.featureSlug, this.item.feature);
  }

  do() {
    this.#set(this.next);
  }

  undo() {
    this.#set(this.previous);
  }
}

/** An undoable for deleting a single osm tag from an element. */
export class UndoableTagDelete extends UndoableTagChange {
  constructor(osmUser: OsmUser, targetFeature: OsmFeature, targetFeatureSlug: string, tagKey: Key) {
    super(osmUser, targetFeature, targetFeatureSlug, tagKey, undefined);
  }
}

/** Several undoables applied as a single step */
export class UndoableGroup implements Undoable {
  undoables: Undoable[];

  constructor(undoables: Undoable[]) {
    this.undoables = undoables;
  }

  do() {
    for (const undoable of this.undoables) undoable.do();
  }

  undo() {
    for (const undoable of reversed(this.undoables)) undoable.undo();
  }
}

let nextTempOsmId = -Math.floor(Date.now() / 1000);
export function createTempOsmId(): number {
  return --nextTempOsmId;
}

/** Add a node to the parent DataTree. Extended by {@link UndoableRouteCreate} and {@link UndoableAreaCreate} */
class UndoableNodeCreate extends OsmUndoable implements Undoable {
  tree: AppDataTree;
  parent: DataTree;
  parentSlug: string;
  slug: string;
  item: DataTree<OsmFeature>;
  #hadParentMember = false;

  constructor(osmUser: OsmUser, tree: AppDataTree, feature: OsmFeature, parent: DataTree, parentSlug: string) {
    super(osmUser);
    this.tree = tree;
    this.item = {
      feature: feature,
      children: {},
      childrenFetched: true,
    };
    this.parent = parent;
    this.parentSlug = parentSlug;
    this.slug = parentSlug ? `${parentSlug}/${crypto.randomUUID()}` : crypto.randomUUID();
  }

  do() {
    this.parent.children ??= {};
    this.parent.children[this.slug] = this.item;
    const reactiveNode = this.parent.children[this.slug]!;
    this.tree.setReactiveNode(this.slug, reactiveNode);
    dataClient.registerLocalNode(this.slug, reactiveNode);
    if (this.parent.childrenFetched) dataClient.registerLocalNode(this.parentSlug, this.parent);

    this.osmUser.markAsDirty(undefined, this.slug, this.item.feature);

    if (this.parent.feature.type === "relation") {
      const feature = this.parent.feature;
      const member = { type: this.item.feature.type, ref: this.item.feature.id, role: "" };
      this.#hadParentMember = feature.members.some((m) => m.type === member.type && m.ref === member.ref);
      if (!this.#hadParentMember) {
        const before = snapshot(feature);
        feature.members = [...feature.members, member];
        this.osmUser.markAsDirty(before, this.parentSlug, feature);
      }
    }
  }

  undo() {
    if (this.parent.feature.type === "relation" && !this.#hadParentMember) {
      const feature = this.parent.feature;
      const before = snapshot(feature);
      feature.members = feature.members.filter(
        (m) => !(m.type === this.item.feature.type && m.ref === this.item.feature.id),
      );
      this.osmUser.markAsDirty(before, this.parentSlug, feature);
    }

    // The node may also have been added to other relations after its creation (multi-sector
    // fixes, moving it around): their pending member additions must go too, or the changeset
    // would reference a node that is no longer being created (issue #648)
    detachFromPendingRelations(this.osmUser, this.tree, this.item.feature, this.parentSlug);

    dataClient.unregisterLocalNode(this.slug);
    this.tree.deleteReactiveNode(this.slug);
    if (this.parent.children) {
      delete this.parent.children[this.slug];
      this.osmUser.markAsDirty(this.item.feature, this.slug, undefined);
    }
  }
}

/**
 * Removes the pending member additions referencing `feature` from every relation change, except
 * `exceptSlug` (issue #648): a created node that is being undone or reverted must not leave
 * relations holding a member that points to a node which is no longer being created. Loaded
 * relations are updated in the tree too, so the UI drops the member immediately.
 */
function detachFromPendingRelations(
  osmUser: OsmUser,
  tree: AppDataTree,
  feature: OsmFeature,
  exceptSlug?: string,
): { slug: string; members: OsmRelation["members"] }[] {
  const detached: { slug: string; members: OsmRelation["members"] }[] = [];
  const holdsMember = (rel: OsmRelation) => rel.members.some((m) => m.type === feature.type && m.ref === feature.id);
  // Collected first: markAsDirty may delete entries from the map while we iterate it
  const slugs = [...osmUser.changes.entries()]
    .filter(([slug, change]) => slug !== exceptSlug && change.final?.type === "relation" && holdsMember(change.final))
    .map(([slug]) => slug);
  for (const slug of slugs) {
    // Loaded relation: remove the member from the reactive feature, like the direct-parent case
    const treeFeature = tree.getReactiveNode(slug)?.feature;
    if (treeFeature?.type === "relation" && holdsMember(treeFeature)) {
      const before = snapshot(treeFeature);
      detached.push({ slug, members: treeFeature.members });
      treeFeature.members = treeFeature.members.filter((m) => !(m.type === feature.type && m.ref === feature.id));
      osmUser.markAsDirty(before, slug, treeFeature);
      continue;
    }
    // Not loaded: the pending change is the only place holding the member
    const final = osmUser.changes.get(slug)?.final;
    if (!final || final.type !== "relation" || !holdsMember(final)) continue;
    detached.push({ slug, members: final.members });
    osmUser.markAsDirty(final, slug, {
      ...final,
      members: final.members.filter((m) => !(m.type === feature.type && m.ref === feature.id)),
    });
  }
  return detached;
}

/**
 * The revert of a pending creation from the "push to OSM" review (issue #648): the created feature
 * never existed upstream, so reverting it deletes it outright — from the tree and from every
 * relation it had been added to — instead of trying to restore an initial state that does not
 * exist. The whole pending change entry disappears with it. Created descendants (a created sector
 * holding created routes, for instance) are reverted with it, so nothing is orphaned (issue #661).
 */
export class UndoableNodeCreateRevert extends OsmUndoable implements Undoable {
  #feature: OsmFeature;
  #detached: { slug: string; members: OsmRelation["members"] }[] = [];
  #parentSlug: string | undefined;
  #removedFromParent = false;
  /** Created descendants, parents before children */
  #createdChildren: {
    slug: string;
    feature: OsmFeature;
    node: DataTree<OsmFeature>;
    detached: { slug: string; members: OsmRelation["members"] }[];
  }[] = [];

  constructor(
    osmUser: OsmUser,
    private tree: AppDataTree,
    private node: DataTree<OsmFeature>,
    private slug: string,
  ) {
    super(osmUser);
    this.#feature = snapshot(node.feature);
    this.#collectCreatedChildren(node);
  }

  /** A descendant is part of the revert when it is itself a pending creation (no initial state) */
  #collectCreatedChildren(node: DataTree) {
    for (const [childSlug, child] of Object.entries(node.children ?? {})) {
      if (child.feature.type === "geographic") continue;
      if (this.osmUser.changes.get(childSlug)?.initial !== undefined) continue;
      this.#createdChildren.push({
        slug: childSlug,
        feature: snapshot(child.feature),
        node: child as DataTree<OsmFeature>,
        detached: [],
      });
      // Only created subtrees cascade: an upstream member may hold its own created descendants,
      // which stay attached to it and must survive this revert
      this.#collectCreatedChildren(child);
    }
  }

  #restoreDetachedMembers(detached: { slug: string; members: OsmRelation["members"] }[]) {
    for (const { slug, members } of reversed(detached)) {
      const relation = this.tree.getReactiveNode(slug);
      const feature = relation?.feature;
      if (feature?.type === "relation") {
        const before = snapshot(feature);
        feature.members = members;
        this.osmUser.markAsDirty(before, slug, feature);
      } else {
        const change = this.osmUser.changes.get(slug);
        if (change?.final?.type === "relation") {
          this.osmUser.markAsDirty(change.final, slug, { ...change.final, members });
        }
      }
    }
  }

  do() {
    // Revert the created descendants first, then the feature itself
    for (const child of this.#createdChildren) {
      child.detached = detachFromPendingRelations(this.osmUser, this.tree, child.feature);
      dataClient.unregisterLocalNode(child.slug);
      this.tree.deleteReactiveNode(child.slug);
      this.osmUser.markAsDirty(child.feature, child.slug, undefined);
    }

    this.#detached = detachFromPendingRelations(this.osmUser, this.tree, this.#feature);
    this.#parentSlug = getParentSlug(this.slug);

    dataClient.unregisterLocalNode(this.slug);
    this.tree.deleteReactiveNode(this.slug);
    const parent = this.#parentSlug !== undefined ? this.tree.getReactiveNode(this.#parentSlug) : undefined;
    if (parent?.children && parent.children[this.slug]) {
      delete parent.children[this.slug];
      this.#removedFromParent = true;
      if (parent.childrenFetched) dataClient.registerLocalNode(this.#parentSlug!, parent);
    }
    // Removing the entry entirely: the feature never existed upstream, and a placeholder delete
    // would make the whole diff fail
    this.osmUser.markAsDirty(this.#feature, this.slug, undefined);
  }

  undo() {
    // Restore the member of every relation it was detached from, then the tree node and its
    // pending creation change, then the created descendants (children before parents)
    this.#restoreDetachedMembers(this.#detached);
    if (this.#parentSlug !== undefined && this.#removedFromParent) {
      const parent = this.tree.getReactiveNode(this.#parentSlug);
      if (parent) {
        parent.children ??= {};
        parent.children[this.slug] = this.node;
        const reactive = parent.children[this.slug]!;
        this.tree.setReactiveNode(this.slug, reactive);
        dataClient.registerLocalNode(this.slug, reactive);
        if (parent.childrenFetched) dataClient.registerLocalNode(this.#parentSlug, parent);
      }
    }
    this.osmUser.markAsDirty(undefined, this.slug, this.#feature);
    for (const child of reversed(this.#createdChildren)) {
      this.#restoreDetachedMembers(child.detached);
      this.tree.setReactiveNode(child.slug, child.node);
      dataClient.registerLocalNode(child.slug, child.node);
      this.osmUser.markAsDirty(undefined, child.slug, child.feature);
    }
  }
}

/** Add a new route to the parent DataTree */
export class UndoableRouteCreate extends UndoableNodeCreate {
  constructor(
    osmUser: OsmUser,
    tree: AppDataTree,
    parent: DataTree,
    parentSlug: string,
    coordinates: { lat: number; lon: number } = { lat: 0, lon: 0 },
    name?: string,
  ) {
    const newRoute: OsmNode = {
      type: "node",
      id: createTempOsmId(),
      version: 0,
      tags: {
        sport: "climbing",
        climbing: "route_bottom",
        ...(name ? { name } : {}),
      },
      changeset: 0,
      lat: coordinates.lat,
      lon: coordinates.lon,
      timestamp: "-1",
      uid: -1,
      user: "",
    };
    super(osmUser, tree, newRoute, parent, parentSlug);
  }
}

/** Add a new area to the parent DataTree */
export class UndoableAreaCreate extends UndoableNodeCreate {
  constructor(
    osmUser: OsmUser,
    tree: AppDataTree,
    parent: DataTree,
    parentSlug: string,
    name?: string,
    climbing: "area" | "crag" = "area",
  ) {
    const newArea: OsmRelation = {
      type: "relation",
      id: createTempOsmId(),
      version: 0,
      tags: {
        sport: "climbing",
        climbing,
        ...(name ? { name } : {}),
      },
      changeset: 0,
      members: [],
      timestamp: "-1",
      uid: -1,
      user: "",
    };
    super(osmUser, tree, newArea, parent, parentSlug);
  }
}

const PRESERVE_NON_CLIMBING_KEYS = new Set([
  "natural",
  "tourism",
  "leisure",
  "amenity",
  "historic",
  "man_made",
  "highway",
  "landuse",
  "boundary",
  "waterway",
  "place",
  "building",
]);

/**
 * Converts a node/way climbing area into an OSM site relation so it can hold member routes/sectors.
 * Non-climbing landmarks or ways are preserved (with climbing tags stripped) as members of the new relation;
 * standalone climbing crag nodes are deleted and replaced by the relation.
 */
export class UndoablePromoteAreaToRelation extends OsmUndoable implements Undoable {
  #oldFeature: OsmFeature;
  #newRelation: OsmRelation & { center?: { lat: number; lon: number } };
  #keptFeature: OsmFeature | undefined;
  #replacedChangeKey: string | undefined;
  #prevNodeChange: { initial: OsmFeature | undefined; final: OsmFeature | undefined } | undefined;
  #prevChildrenFetched: true | undefined;
  #grandParentMemberIndex = -1;
  #oldGrandParentMember: OsmRelation["members"][number] | undefined;

  constructor(
    osmUser: OsmUser,
    private node: DataTree<OsmFeature>,
    private slug: string,
    private grandParent?: DataTree,
    private grandParentSlug?: string,
  ) {
    super(osmUser);
    this.#oldFeature = snapshot(node.feature);
    const shouldKeepOriginal =
      this.#oldFeature.type === "way" ||
      Object.keys(this.#oldFeature.tags ?? {}).some((k) => PRESERVE_NON_CLIMBING_KEYS.has(k));

    const tags = { ...(this.#oldFeature.tags ?? {}) } as Record<string, string>;
    tags.type = "site";
    tags.site ??= "climbing";

    const coords = getCoordinates(this.#oldFeature);
    this.#newRelation = {
      type: "relation",
      id: createTempOsmId(),
      version: 0,
      changeset: 0,
      timestamp: "-1",
      uid: -1,
      user: "",
      members: shouldKeepOriginal ? [{ type: this.#oldFeature.type, ref: this.#oldFeature.id, role: "" }] : [],
      tags,
      ...(coords ? { center: coords } : {}),
    };

    if (shouldKeepOriginal) {
      const kept = snapshot(this.#oldFeature);
      if (kept.tags) {
        delete kept.tags.climbing;
        delete kept.tags.sport;
        delete kept.tags.type;
        delete kept.tags.site;
      }
      this.#keptFeature = kept;
      this.#replacedChangeKey = `${slug}#kept-${getStaticIdentifier(this.#oldFeature.type, this.#oldFeature.id)}`;
    } else if (this.#oldFeature.id > 0) {
      this.#replacedChangeKey = `${slug}#replaced-${getStaticIdentifier(this.#oldFeature.type, this.#oldFeature.id)}`;
    }
  }

  do() {
    this.#prevChildrenFetched = this.node.childrenFetched;
    const existingChange = this.osmUser.changes.get(this.slug);
    this.#prevNodeChange = existingChange
      ? { initial: snapshot(existingChange.initial), final: snapshot(existingChange.final) }
      : undefined;

    if (this.grandParent?.feature.type === "relation") {
      const rel = this.grandParent.feature;
      this.#grandParentMemberIndex = rel.members.findIndex(
        (m) => m.type === this.#oldFeature.type && m.ref === this.#oldFeature.id,
      );
      if (this.#grandParentMemberIndex !== -1) {
        const before = snapshot(rel);
        this.#oldGrandParentMember = rel.members[this.#grandParentMemberIndex];
        const nextMembers = [...rel.members];
        nextMembers[this.#grandParentMemberIndex] = {
          type: "relation",
          ref: this.#newRelation.id,
          role: this.#oldGrandParentMember!.role,
        };
        rel.members = nextMembers;
        this.osmUser.markAsDirty(before, this.grandParentSlug!, rel);
      }
    }

    this.node.feature = snapshot(this.#newRelation);
    this.node.children ??= {};
    this.node.childrenFetched = true;
    dataClient.registerLocalNode(this.slug, this.node);

    this.osmUser.changes.delete(this.slug);
    this.osmUser.markAsDirty(undefined, this.slug, this.node.feature);

    if (this.#replacedChangeKey) {
      const initialForReplaced = this.#prevNodeChange?.initial ?? this.#oldFeature;
      if (this.#keptFeature) {
        this.osmUser.markAsDirty(
          initialForReplaced?.id && initialForReplaced.id > 0 ? snapshot(initialForReplaced) : undefined,
          this.#replacedChangeKey,
          this.#keptFeature,
        );
      } else if (initialForReplaced && initialForReplaced.id > 0) {
        this.osmUser.markAsDirty(snapshot(initialForReplaced), this.#replacedChangeKey, undefined);
      }
    }
  }

  undo() {
    if (
      this.grandParent?.feature.type === "relation" &&
      this.#oldGrandParentMember &&
      this.#grandParentMemberIndex !== -1
    ) {
      const rel = this.grandParent.feature;
      const before = snapshot(rel);
      const nextMembers = [...rel.members];
      nextMembers[this.#grandParentMemberIndex] = this.#oldGrandParentMember;
      rel.members = nextMembers;
      this.osmUser.markAsDirty(before, this.grandParentSlug!, rel);
    }

    this.node.feature = snapshot(this.#oldFeature);
    this.node.childrenFetched = this.#prevChildrenFetched;
    dataClient.registerLocalNode(this.slug, this.node);

    if (this.#replacedChangeKey) {
      this.osmUser.changes.delete(this.#replacedChangeKey);
    }
    this.osmUser.changes.delete(this.slug);
    if (this.#prevNodeChange) {
      this.osmUser.changes.set(this.slug, {
        initial: snapshot(this.#prevNodeChange.initial),
        final: snapshot(this.#prevNodeChange.final),
      });
    }
  }
}

/** Move an OSM node/area/gym from its current parent to a new parent (geographic region or relation). */
export class UndoableReparentNode extends OsmUndoable implements Undoable {
  readonly newSlug: string;
  #oldMemberIndex = -1;
  #removedMember: OsmRelation["members"][number] | undefined;
  #addedToNewParent = false;

  constructor(
    osmUser: OsmUser,
    private tree: AppDataTree,
    private node: DataTree<OsmFeature>,
    private oldSlug: string,
    private oldParent: DataTree,
    private oldParentSlug: string,
    private newParent: DataTree,
    private newParentSlug: string,
  ) {
    super(osmUser);
    const segment = oldSlug.slice(oldSlug.lastIndexOf("/") + 1);
    const candidate = newParentSlug ? `${newParentSlug}/${segment}` : segment;
    this.newSlug =
      newParent.children?.[candidate] && candidate !== oldSlug
        ? `${newParentSlug ? `${newParentSlug}/` : ""}${segment}-${crypto.randomUUID().slice(0, 6)}`
        : candidate;
  }

  #rekeySubtree(root: DataTree, fromPrefix: string, toPrefix: string) {
    if (!root.children) return;
    const updated: Record<string, DataTree> = {};
    for (const [oldChildSlug, child] of Object.entries(root.children)) {
      const nextChildSlug = oldChildSlug.startsWith(`${fromPrefix}/`)
        ? `${toPrefix}${oldChildSlug.slice(fromPrefix.length)}`
        : oldChildSlug;
      this.tree.deleteReactiveNode(oldChildSlug);
      dataClient.unregisterLocalNode(oldChildSlug);
      // The descendants move with it: their new slugs are kept for the reload (issue #728)
      this.osmUser.recordMove(oldChildSlug, nextChildSlug, child.feature);
      this.#rekeySubtree(child, fromPrefix, toPrefix);
      updated[nextChildSlug] = child;
    }
    root.children = updated;
    for (const [nextChildSlug, child] of Object.entries(root.children)) {
      this.tree.setReactiveNode(nextChildSlug, child);
      dataClient.registerLocalNode(nextChildSlug, child);
    }
  }

  #move(
    fromSlug: string,
    toSlug: string,
    fromParent: DataTree,
    fromParentSlug: string,
    toParent: DataTree,
    toParentSlug: string,
    isUndo: boolean,
  ) {
    if (fromParent === toParent && fromSlug === toSlug) return;

    if (fromParent.children) delete fromParent.children[fromSlug];
    this.tree.deleteReactiveNode(fromSlug);
    dataClient.unregisterLocalNode(fromSlug);

    this.#rekeySubtree(this.node, fromSlug, toSlug);

    toParent.children ??= {};
    toParent.children[toSlug] = this.node;
    const reactiveNode = toParent.children[toSlug]!;
    this.tree.setReactiveNode(toSlug, reactiveNode);
    dataClient.registerLocalNode(toSlug, reactiveNode);
    if (fromParent.childrenFetched) dataClient.registerLocalNode(fromParentSlug, fromParent);
    if (toParent.childrenFetched) dataClient.registerLocalNode(toParentSlug, toParent);
    this.osmUser.recordMove(fromSlug, toSlug, this.node.feature);

    if (fromParent.feature.type === "relation") {
      const rel = fromParent.feature;
      const before = snapshot(rel);
      if (!isUndo) {
        this.#oldMemberIndex = rel.members.findIndex(
          (m) => m.type === this.node.feature.type && m.ref === this.node.feature.id,
        );
        if (this.#oldMemberIndex !== -1) {
          this.#removedMember = rel.members[this.#oldMemberIndex];
          rel.members = rel.members.filter((_, idx) => idx !== this.#oldMemberIndex);
          this.osmUser.markAsDirty(before, fromParentSlug, rel);
        }
      } else if (this.#addedToNewParent) {
        rel.members = rel.members.filter((m) => !(m.type === this.node.feature.type && m.ref === this.node.feature.id));
        this.osmUser.markAsDirty(before, fromParentSlug, rel);
      }
    }

    if (toParent.feature.type === "relation") {
      const rel = toParent.feature;
      const before = snapshot(rel);
      if (!isUndo) {
        const exists = rel.members.some((m) => m.type === this.node.feature.type && m.ref === this.node.feature.id);
        this.#addedToNewParent = !exists;
        if (!exists) {
          rel.members = [...rel.members, { type: this.node.feature.type, ref: this.node.feature.id, role: "" }];
          this.osmUser.markAsDirty(before, toParentSlug, rel);
        }
      } else if (this.#removedMember) {
        const nextMembers = [...rel.members];
        nextMembers.splice(Math.min(this.#oldMemberIndex, nextMembers.length), 0, this.#removedMember);
        rel.members = nextMembers;
        this.osmUser.markAsDirty(before, toParentSlug, rel);
      }
    }
  }

  do() {
    this.#move(
      this.oldSlug,
      this.newSlug,
      this.oldParent,
      this.oldParentSlug,
      this.newParent,
      this.newParentSlug,
      false,
    );
  }

  undo() {
    this.#move(
      this.newSlug,
      this.oldSlug,
      this.newParent,
      this.newParentSlug,
      this.oldParent,
      this.oldParentSlug,
      true,
    );
  }
}

/** Delete an existing or newly created node from the DataTree and mark it deleted in OSM. */
export class UndoableNodeDelete extends OsmUndoable implements Undoable {
  #featureBefore: OsmFeature;
  #memberIndex = -1;
  #removedMember: OsmRelation["members"][number] | undefined;

  constructor(
    osmUser: OsmUser,
    private tree: AppDataTree,
    private node: DataTree<OsmFeature>,
    private slug: string,
    private parent: DataTree,
    private parentSlug: string,
  ) {
    super(osmUser);
    this.#featureBefore = snapshot(node.feature);
  }

  #collectDescendants(root: DataTree): [string, DataTree][] {
    const entries: [string, DataTree][] = [];
    for (const [childSlug, child] of Object.entries(root.children ?? {})) {
      entries.push([childSlug, child], ...this.#collectDescendants(child));
    }
    return entries;
  }

  do() {
    if (this.parent.feature.type === "relation") {
      const rel = this.parent.feature;
      const before = snapshot(rel);
      this.#memberIndex = rel.members.findIndex(
        (m) => m.type === this.node.feature.type && m.ref === this.node.feature.id,
      );
      if (this.#memberIndex !== -1) {
        this.#removedMember = rel.members[this.#memberIndex];
        rel.members = rel.members.filter((_, idx) => idx !== this.#memberIndex);
        this.osmUser.markAsDirty(before, this.parentSlug, rel);
      }
    }

    for (const [descSlug] of this.#collectDescendants(this.node)) {
      this.tree.deleteReactiveNode(descSlug);
      dataClient.unregisterLocalNode(descSlug);
    }
    this.tree.deleteReactiveNode(this.slug);
    dataClient.unregisterLocalNode(this.slug);

    if (this.parent.children) {
      delete this.parent.children[this.slug];
      if (this.parent.childrenFetched) dataClient.registerLocalNode(this.parentSlug, this.parent);
    }

    this.osmUser.markAsDirty(this.#featureBefore, this.slug, undefined);
  }

  undo() {
    this.parent.children ??= {};
    this.parent.children[this.slug] = this.node;
    const reactiveNode = this.parent.children[this.slug]!;
    this.tree.setReactiveNode(this.slug, reactiveNode);
    dataClient.registerLocalNode(this.slug, reactiveNode);
    for (const [descSlug, descNode] of this.#collectDescendants(reactiveNode)) {
      this.tree.setReactiveNode(descSlug, descNode);
      dataClient.registerLocalNode(descSlug, descNode);
    }
    if (this.parent.childrenFetched) dataClient.registerLocalNode(this.parentSlug, this.parent);

    if (this.parent.feature.type === "relation" && this.#removedMember) {
      const rel = this.parent.feature;
      const before = snapshot(rel);
      const nextMembers = [...rel.members];
      nextMembers.splice(Math.min(this.#memberIndex, nextMembers.length), 0, this.#removedMember);
      rel.members = nextMembers;
      this.osmUser.markAsDirty(before, this.parentSlug, rel);
    }

    this.osmUser.markAsDirty(undefined, this.slug, this.#featureBefore);
  }
}

/** Completely replace a feature with another. Set the new feature to undefined to reset to initial. */
export class UndoableFeatureSet extends OsmUndoable implements Undoable {
  item: DataTree<OsmFeature>;
  featureSlug: string;
  newFeature: OsmFeature | undefined;
  featureBefore: OsmFeature | undefined;

  /**
   * @param newFeature Set this to undefined to reset the feature to its initial state.
   */
  constructor(osmUser: OsmUser, item: DataTree<OsmFeature>, featureSlug: string, newFeature: OsmFeature | undefined) {
    super(osmUser);
    this.item = item;
    this.featureSlug = featureSlug;
    this.newFeature = newFeature;
  }

  do() {
    this.featureBefore = this.item.feature;
    let newFeature = this.newFeature;
    if (!newFeature) {
      const savedFeature = this.osmUser.changes.get(this.featureSlug)?.initial;
      if (!savedFeature) {
        console.warn("Cannot reset feature with no changes saved in change list.");
        return;
      }
      this.osmUser.changes.delete(this.featureSlug);
      newFeature = savedFeature;
    } else {
      this.osmUser.markAsDirty(this.featureBefore, this.featureSlug, this.newFeature);
    }
    this.item.feature = newFeature;
  }

  undo() {
    if (this.featureBefore) {
      this.osmUser.markAsDirty(this.newFeature, this.featureSlug, this.featureBefore);
      this.item.feature = this.featureBefore;
      this.featureBefore = undefined;
    }
  }
}

/**
 * A cliff line (`natural=cliff`) or boulder polygon (`natural=stone` + `sport=climbing` +
 * `climbing=boulder`) drawn on
 * the map from clicked points (issue #473), optionally added as a member of the climbing area or
 * crag relation it was placed in. Cliffs live outside of the data tree: the way and its nodes are
 * tracked in `createdCliffWays` so the map can draw them, and everything is uploaded with the
 * next changeset (nodes first, see orderCreatedForDiffUpload).
 */
export class UndoableCliffWayCreate extends OsmUndoable implements Undoable {
  /** Slug of the pending cliff way change (`cliff/w<temp id>` or `rock/w<temp id>`) */
  key: string;
  #way: OsmWay;
  #nodes: OsmNode[];
  #addedMember = false;

  constructor(
    osmUser: OsmUser,
    kind: "cliff" | "boulder",
    positions: Coordinates[],
    private relation?: { item: DataTree<OsmRelation>; slug: string },
  ) {
    super(osmUser);
    this.#nodes = positions.map((position) => ({
      type: "node" as const,
      id: createTempOsmId(),
      version: 0,
      tags: {},
      changeset: 0,
      lat: position.lat,
      lon: position.lon,
      timestamp: "-1",
      uid: -1,
      user: "",
    }));
    // A boulder is a closed way: its first node is repeated at the end
    const nodeIds = this.#nodes.map((node) => node.id);
    this.#way = {
      type: "way",
      id: createTempOsmId(),
      version: 0,
      tags: kind === "boulder" ? { natural: "stone", sport: "climbing", climbing: "boulder" } : { natural: "cliff" },
      changeset: 0,
      nodes: kind === "boulder" && nodeIds.length > 0 ? [...nodeIds, nodeIds[0]!] : nodeIds,
      timestamp: "-1",
      uid: -1,
      user: "",
    };
    this.key = `${kind === "boulder" ? "rock" : "cliff"}/w${this.#way.id}`;
  }

  do() {
    registerCreatedCliffWay({ way: this.#way, nodes: this.#nodes });
    for (const node of this.#nodes) this.osmUser.markAsDirty(undefined, `${this.key.split("/")[0]}/n${node.id}`, node);
    this.osmUser.markAsDirty(undefined, this.key, this.#way);

    if (this.relation) {
      const rel = this.relation.item.feature;
      if (!rel.members.some((m) => m.type === "way" && m.ref === this.#way.id)) {
        const before = snapshot(rel);
        this.#addedMember = true;
        rel.members = [...rel.members, { type: "way", ref: this.#way.id, role: "" }];
        this.osmUser.markAsDirty(before, this.relation.slug, rel);
      }
    }
  }

  undo() {
    if (this.relation && this.#addedMember) {
      const rel = this.relation.item.feature;
      const before = snapshot(rel);
      rel.members = rel.members.filter((m) => !(m.type === "way" && m.ref === this.#way.id));
      this.osmUser.markAsDirty(before, this.relation.slug, rel);
    }
    unregisterCreatedCliffWay({ way: this.#way, nodes: this.#nodes });
    for (const node of this.#nodes) {
      // Undoing a creation cancels the pending changes entirely
      this.osmUser.markAsDirty(node, `${this.key.split("/")[0]}/n${node.id}`, undefined);
    }
    this.osmUser.markAsDirty(this.#way, this.key, undefined);
  }
}

/**
 * Reverts a pending change whose feature is not loaded in the current page's data tree (issue
 * #791): an edit made on another page or region still shows in the pending-edits dialog, but the
 * change entry alone holds both versions there. Created features (no initial state) are dropped
 * entirely: their entry disappears and the local node registry releases the slug, like
 * {@link UndoableNodeCreateRevert} does for loaded creations.
 */
export class UndoableChangeEntryRevert extends OsmUndoable implements Undoable {
  #slug: string;
  #change: { initial: OsmFeature | undefined; final: OsmFeature | undefined } | undefined;
  #createdFeature: OsmFeature | undefined;

  constructor(osmUser: OsmUser, slug: string) {
    super(osmUser);
    this.#slug = slug;
    const change = osmUser.changes.get(slug);
    this.#change = change ? { initial: snapshot(change.initial), final: snapshot(change.final) } : undefined;
    this.#createdFeature = change?.initial === undefined ? change?.final : undefined;
  }

  do() {
    const change = this.osmUser.changes.get(this.#slug);
    if (!change) return;
    if (change.initial) {
      this.osmUser.markAsDirty(change.final, this.#slug, change.initial);
    } else if (change.final) {
      dataClient.unregisterLocalNode(this.#slug);
      this.osmUser.markAsDirty(change.final, this.#slug, undefined);
    }
  }

  undo() {
    if (!this.#change) return;
    if (this.#createdFeature) dataClient.registerLocalNode(this.#slug, { feature: this.#createdFeature } as DataTree);
    // markAsDirty re-mirrors the restored entry into the local database and the pending storage
    this.osmUser.markAsDirty(this.#change.initial, this.#slug, this.#change.final);
  }
}
