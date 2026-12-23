import { createContext } from "svelte";
import type { AppDataTree } from "./app-data-tree.svelte";
import { dataClient } from "./network/data-client";
import type { BreadcrumbSegment, DataTree } from "#lib/types.js";
import type { FromCurrent } from "#components/shell/providers/types.js";
import { UndoManager } from "./undo/undo-stack";
import {
  UndoableAreaCreate,
  UndoableCliffWayCreate,
  UndoableFeatureSet,
  UndoableGroup,
  UndoableMove,
  UndoableNodeCreateRevert,
  UndoableNodeDelete,
  UndoablePromoteAreaToRelation,
  UndoableRelationMembersSet,
  UndoableReparentNode,
  UndoableRouteCreate,
  UndoableTagChange,
  UndoableTagDelete,
  UndoableChangeEntryRevert,
} from "./undo/actions";
import { getParentSlug } from "#lib/helpers/slug.js";
import { convertGrade, getScale, type ScaleId } from "@bloknote/holy-grade";
import { getGrade, scaleIdToTag } from "@bloknote/osm-climbing";
import { OsmUser } from "./network/osm.svelte";
import type { Coordinates, DataJSON } from "@bloknote/common";
import type { Key, OsmFeature, OsmRelation } from "osm-api";
import { getStaticIdentifier, sameRelationMember, type BasicOsmType } from "@bloknote/common";
import { featureToType } from "./parse/data.js";
import type { RelationMemberRef } from "./parse/diagnostics.js";
import {
  cliffWayEntry,
  cliffWayId,
  cliffWayKeyForNode,
  ensureCliffWayVersioned,
  isCliffWaySlug,
  UndoableCliffWayNodeMove,
  UndoableCliffWayPointDelete,
  UndoableCliffWayPointInsert,
  UndoableCliffWayRevert,
  UndoableCliffWayTagChange,
} from "./cliff-ways.svelte.js";
import { UndoableCliffNodeRevert } from "./cliffs.svelte.js";
import { UndoableWayNodeRevert } from "./route-ways.svelte.js";

export interface Breadcrumbs {
  slugs: string[];
  items: BreadcrumbSegment[];
}

/**
 * Pending OSM edits and the undo stack live app-wide: every AppState instance shares them, so
 * changes survive navigation between the world section and the settings pages (issue #203).
 */
export const sharedOsmUser = new OsmUser();
const sharedUndoStack = new UndoManager();

export class AppState {
  tree: AppDataTree;
  breadcrumbs: Breadcrumbs;
  currentNode: FromCurrent<DataTree>;

  /**
   * Pending OSM edits and the undo stack are shared by every AppState instance: they survive
   * navigation between the world section and the settings pages, so changes made from one place
   * (e.g. a route created from the ticks list) can be reviewed, undone and pushed from another
   * (issue #203). Tests inject fresh instances to stay isolated.
   */
  osmUser: OsmUser;
  undoStack: UndoManager;

  constructor(
    tree: AppDataTree,
    breadcrumbs: Breadcrumbs,
    currentNode: FromCurrent<DataTree>,
    osmUser: OsmUser = sharedOsmUser,
    undoStack: UndoManager = sharedUndoStack,
  ) {
    this.tree = tree;
    this.breadcrumbs = breadcrumbs;
    this.currentNode = currentNode;
    this.osmUser = osmUser;
    this.undoStack = undoStack;
  }

  #childrenInFlight = new Map<string, Promise<void>>();

  fetchChildren(targetSlug: string): Promise<void> {
    const node = this.tree.getReactiveNode(targetSlug);
    // Abort if children are already marked as fetched
    if (!node || node.childrenFetched) return Promise.resolve();

    let pending = this.#childrenInFlight.get(targetSlug);
    if (!pending) {
      pending = this.#fetchChildren(targetSlug).finally(() => this.#childrenInFlight.delete(targetSlug));
      this.#childrenInFlight.set(targetSlug, pending);
    }
    return pending;
  }

  async #fetchChildren(targetSlug: string): Promise<void> {
    const node = this.tree.getReactiveNode(targetSlug);
    if (!node || node.childrenFetched) return;

    const childrenData = await dataClient.getChildren(targetSlug);
    if (!childrenData) return;

    // Re-apply the pending edits of the children after a page reload (issue #177): modified
    // children show their pending version, and locally created children are added back even
    // though the dataset does not know them yet. Each change is only applied when the dataset
    // child is still the element the change was made on (issue #585): a slug can point at
    // another feature after a dataset update, and replaying the edit there would delete or
    // overwrite it.
    for (const [childSlug, change] of this.osmUser.changes) {
      if (getParentSlug(childSlug) !== targetSlug) continue;
      const identity = change.final ?? change.initial;
      const current = childrenData[childSlug];
      if (current && identity && (current.type !== identity.type || current.id !== identity.id)) continue;
      if (change.final) {
        childrenData[childSlug] = change.final as DataJSON;
      } else if (current) {
        delete childrenData[childSlug];
      }
    }

    node.children ??= {};
    for (const [childSlug, data] of Object.entries(childrenData)) {
      if (!node.children[childSlug]) {
        const reactiveChild = this.tree.getReactiveNode(childSlug);
        // If the node was partially loaded (only some children, not all), then the child might already be present in the parent.
        // We then don't need to create a new child, we reuse the existing one.
        // In the other case, we create it and add it to node.children. When we get it back from node.children, it is reactive.
        if (reactiveChild) {
          node.children[childSlug] = reactiveChild;
        } else {
          node.children[childSlug] = { feature: data };
          this.tree.setReactiveNode(childSlug, node.children[childSlug]);
        }
      }
    }

    node.childrenFetched = true;
  }

  /**
   * Applies {@link UndoableTagChange}
   *
   * Set the value to `undefined` to remove the tag, or use {@link deleteTag}
   */
  setTag(targetSlug: string, tagKey: Key, newValue: string | undefined) {
    // Cliff and boulder ways live outside of the data tree: their tags flow through the working
    // copy (issue #798)
    if (isCliffWaySlug(targetSlug)) {
      void this.setCliffWayTag(targetSlug, tagKey, newValue);
      return;
    }
    const node = this.tree.getReactiveNode(targetSlug);
    const feature = node?.feature;
    if (!feature || feature.type === "geographic") return;
    if (feature.tags?.[tagKey] === newValue) return;

    this.undoStack.do(new UndoableTagChange(this.osmUser, feature, targetSlug, tagKey, newValue));
  }

  /**
   * Sets a tag of a cliff or boulder way (`cliff/w123`, `rock/w-4`) as a pending OSM edit,
   * undoable. Static copies are fetched from the OSM API first, so the change carries the
   * complete tags of the real way (issue #798).
   */
  async setCliffWayTag(key: string, tagKey: Key, newValue: string | undefined) {
    const entry = cliffWayEntry(key);
    if (!entry) return;
    if (entry.way.tags?.[tagKey] === newValue) return;
    if (!(await ensureCliffWayVersioned(key))) {
      console.warn(`Could not fetch the current state of ${key} from the OSM API: the tag was not changed`);
      return;
    }
    this.undoStack.do(new UndoableCliffWayTagChange(this.osmUser, key, tagKey, newValue));
  }

  /** Applies {@link UndoableMove}. Only nodes can be moved. */
  setCoordinates(targetSlug: string, position: { lat: number; lon: number }) {
    const node = this.tree.getReactiveNode(targetSlug);
    const feature = node?.feature;
    if (!feature || feature.type !== "node") return;

    this.undoStack.do(new UndoableMove(this.osmUser, feature, targetSlug, position));
  }

  /** Applies {@link UndoableTagDelete} to remove the tag completely */
  deleteTag(targetSlug: string, tagKey: Key) {
    if (isCliffWaySlug(targetSlug)) {
      void this.setCliffWayTag(targetSlug, tagKey, undefined);
      return;
    }
    const node = this.tree.getReactiveNode(targetSlug);
    const feature = node?.feature;
    if (!feature || feature.type === "geographic") return;

    this.undoStack.do(new UndoableTagDelete(this.osmUser, feature, targetSlug, tagKey));
  }

  /** Applies a multi-tag set/remove patch as a single undoable step. */
  applyTagPatch(targetSlug: string, patch: { set?: Partial<Record<Key, string>>; remove?: Key[] }) {
    const node = this.tree.getReactiveNode(targetSlug);
    const feature = node?.feature;
    if (!feature || feature.type === "geographic") return;

    this.undoStack.beginGroup();
    for (const [k, v] of Object.entries(patch.set ?? {})) {
      if (v !== undefined) this.setTag(targetSlug, k as Key, v);
    }
    for (const k of patch.remove ?? []) {
      this.deleteTag(targetSlug, k);
    }
    this.undoStack.endGroup();
  }

  /**
   * Removes a member from the relation at `parentSlug` (issue #278): used by the diagnostics
   * "route in multiple sectors" fixes to detach the route from one of its sectors.
   */
  removeRelationMember(parentSlug: string, member: { type: BasicOsmType; id: number }) {
    const node = this.tree.getReactiveNode(parentSlug);
    const feature = node?.feature;
    if (!feature || feature.type !== "relation") return;
    this.undoStack.do(
      new UndoableRelationMembersSet(
        this.osmUser,
        node as DataTree<OsmRelation>,
        parentSlug,
        feature.members.filter((m) => !(m.type === member.type && m.ref === member.id)),
      ),
    );
  }

  /**
   * Replaces a member of the relation at `parentSlug` with another one, keeping its role (issue
   * #392): used by the diagnostics fixes that swap a route node member for the whole route way
   * containing it.
   */
  replaceRelationMember(parentSlug: string, from: RelationMemberRef, to: RelationMemberRef) {
    const node = this.tree.getReactiveNode(parentSlug);
    const feature = node?.feature;
    if (!feature || feature.type !== "relation") return;
    const members = feature.members.map((m) =>
      m.type === from.type && m.ref === from.id ? { type: to.type, ref: to.id, role: m.role } : m,
    );
    this.undoStack.do(new UndoableRelationMembersSet(this.osmUser, node as DataTree<OsmRelation>, parentSlug, members));
  }

  /**
   * Areas containing only routes are crags, and areas holding another area are plain areas
   * (issue #571): the climbing tag follows the children automatically, so users never pick
   * between crag and area at creation time. Applied as a plain tag change, so it joins the
   * surrounding undo group when there is one.
   */
  syncAreaKind(slug: string) {
    const node = this.tree.getReactiveNode(slug);
    const feature = node?.feature;
    if (!feature || feature.type === "geographic") return;
    const tags = feature.tags ?? {};
    if (tags.climbing !== "area" && tags.climbing !== "crag") return;
    const children = Object.values(node?.children ?? {})
      .map((child) => child.feature)
      .filter((child) => child.type !== "geographic");
    const target = children.length > 0 && children.every((child) => featureToType(child) === "route") ? "crag" : "area";
    if (tags.climbing === target) return;
    this.undoStack.do(new UndoableTagChange(this.osmUser, feature, slug, "climbing", target));
  }

  /**
   * Applies {@link UndoableRouteCreate} to create a new route in the parent feature.
   */
  createRoute(parent: DataTree, parentSlug: string, coordinates?: Coordinates, name?: string) {
    const action = new UndoableRouteCreate(this.osmUser, this.tree, parent, parentSlug, coordinates, name);
    this.undoStack.do(action);
    // An area holding only routes is a crag (issue #571)
    this.syncAreaKind(parentSlug);
    return action.slug;
  }

  /** Applies {@link UndoableAreaCreate} to create a new area in the parent feature. */
  createArea(parent: DataTree, parentSlug: string, name?: string, climbing: "area" | "crag" = "area") {
    const action = new UndoableAreaCreate(this.osmUser, this.tree, parent, parentSlug, name, climbing);
    this.undoStack.do(action);
    // An area holding another area is a plain area, never a crag (issue #571)
    this.syncAreaKind(parentSlug);
    return action.slug;
  }

  /**
   * Applies {@link UndoableCliffWayCreate} to draw a cliff line or boulder polygon on the map
   * (issue #473). When `relationSlug` points at a climbing area or crag relation, the way is
   * added as a member of it. Returns the slug of the pending cliff way change.
   */
  createCliffWay(kind: "cliff" | "boulder", positions: Coordinates[], relationSlug?: string): string {
    const relation = relationSlug ? this.tree.getReactiveNode(relationSlug) : undefined;
    const action = new UndoableCliffWayCreate(
      this.osmUser,
      kind,
      positions,
      relation?.feature.type === "relation"
        ? { item: relation as DataTree<OsmRelation>, slug: relationSlug! }
        : undefined,
    );
    this.undoStack.do(action);
    return action.key;
  }

  /** Removes a point of a cliff or boulder way as a pending OSM edit, undoable (issue #647) */
  deleteCliffWayPoint(key: string, nodeId: number) {
    this.undoStack.do(new UndoableCliffWayPointDelete(this.osmUser, key, nodeId));
  }

  /**
   * Attaches a parking clicked on the base map to an area relation as a `parking` member, so
   * navigation starts there (issue #651). No-op when the relation already holds it.
   */
  attachParkingToPlace(relationSlug: string, member: { type: "node" | "way"; ref: number }): boolean {
    const relation = this.tree.getReactiveNode(relationSlug);
    if (!relation || relation.feature.type !== "relation") return false;
    const relationFeature = relation.feature;
    if (relationFeature.members.some((m) => m.type === member.type && m.ref === member.ref)) return false;
    this.undoStack.do(
      new UndoableRelationMembersSet(this.osmUser, relation as DataTree<OsmRelation>, relationSlug, [
        ...relationFeature.members,
        { type: member.type, ref: member.ref, role: "parking" },
      ]),
    );
    return true;
  }

  /**
   * Moves a cliff way node as a pending OSM edit (issue #617): the change is undoable, and the
   * position updates of one drag amend the top action instead of flooding the undo stack, so
   * Ctrl+Z reverts the whole drag at once (issue #647).
   */
  moveCliffWayNode(key: string, nodeId: number, position: Coordinates) {
    const node = cliffWayEntry(key)?.nodes.find((n) => n.id === nodeId);
    if (!node) return;
    const top = this.undoStack.top;
    if (top instanceof UndoableCliffWayNodeMove && top.matches(key, nodeId)) {
      top.moveTo(position);
      return;
    }
    this.undoStack.do(new UndoableCliffWayNodeMove(this.osmUser, key, node, position));
  }

  /** Inserts a point in a cliff way as a pending OSM edit, undoable (issue #647) */
  insertCliffWayPoint(key: string, index: number, position: Coordinates) {
    this.undoStack.do(new UndoableCliffWayPointInsert(this.osmUser, key, index, position));
  }

  /**
   * Attaches a cliff or boulder way to a sector relation (issue #473 feedback): the way becomes a
   * member of the sector, and is detached from every other relation of the same place in the same
   * undo step. Both sector and place must be loaded relations. Returns false when nothing was
   * recorded, e.g. the sector is not a loaded relation (issue #797: the caller reports it).
   */
  moveCliffWayToSector(wayKey: string, sectorSlug: string): boolean {
    const wayId = cliffWayId(wayKey);
    if (wayId === undefined) return false;
    const sector = this.tree.getReactiveNode(sectorSlug);
    if (!sector || sector.feature.type !== "relation") return false;
    this.undoStack.beginGroup();
    try {
      this.#detachCliffWay(wayId, sectorSlug);
      if (!sector.feature.members.some((m) => m.type === "way" && m.ref === wayId)) {
        this.undoStack.do(
          new UndoableRelationMembersSet(this.osmUser, sector as DataTree<OsmRelation>, sectorSlug, [
            ...sector.feature.members,
            { type: "way", ref: wayId, role: "" },
          ]),
        );
      }
    } finally {
      this.undoStack.endGroup();
    }
    return true;
  }

  /** Detaches a cliff or boulder way from every relation of the currently open place holding it */
  detachCliffWayFromSectors(wayKey: string) {
    const wayId = cliffWayId(wayKey);
    if (wayId === undefined) return;
    this.undoStack.beginGroup();
    try {
      this.#detachCliffWay(wayId);
    } finally {
      this.undoStack.endGroup();
    }
  }

  /**
   * The relations of the loaded subtree rooted at `rootSlug` (default: the open place), walked
   * depth-first: the root relation itself, then every loaded child. Deeper sectors count too, so
   * the attachment state of a cliff way matches what the attach dialog offers (issue #797).
   */
  relationsInPlace(rootSlug?: string): { node: DataTree<OsmRelation>; slug: string }[] {
    const slug = rootSlug ?? this.breadcrumbs.slugs.at(-1) ?? "";
    const root = this.tree.getReactiveNode(slug);
    const relations: { node: DataTree<OsmRelation>; slug: string }[] = [];
    const visit = (node: DataTree, nodeSlug: string) => {
      if (node.feature.type === "relation") relations.push({ node: node as DataTree<OsmRelation>, slug: nodeSlug });
      for (const [childSlug, child] of Object.entries(node.children ?? {})) visit(child, childSlug);
    };
    if (root) visit(root, slug);
    return relations;
  }

  /** The slugs of the loaded relations of the open place's subtree holding the way as a member */
  cliffWayHolderSlugs(wayId: number, rootSlug?: string): string[] {
    return this.relationsInPlace(rootSlug)
      .filter(({ node }) => node.feature.members.some((m) => m.type === "way" && m.ref === wayId))
      .map(({ slug }) => slug);
  }

  /**
   * Removes the way from every loaded relation around the current place (the place itself and all
   * its loaded descendants), except `exceptSlug`. Undoables are only created for the relations
   * holding it.
   */
  #detachCliffWay(wayId: number, exceptSlug?: string) {
    for (const { node: relation, slug } of this.relationsInPlace()) {
      if (slug === exceptSlug) continue;
      if (!relation.feature.members.some((m) => m.type === "way" && m.ref === wayId)) continue;
      this.undoStack.do(
        new UndoableRelationMembersSet(
          this.osmUser,
          relation,
          slug,
          relation.feature.members.filter((m) => !(m.type === "way" && m.ref === wayId)),
        ),
      );
    }
  }

  /**
   * Reverts the pending OSM changes of a cliff point or cliff/boulder way (`cliff/…`, `rock/…`
   * slugs), which live outside of the data tree and cannot go through resetFeature (issue #473).
   */
  revertCliffChange(slug: string) {
    // Trashing a pending change flows through the undo stack like every other edit (issue #678)
    if (slug.includes("/w")) {
      this.undoStack.do(new UndoableCliffWayRevert(this.osmUser, slug));
      return;
    }
    const wayKey = cliffWayKeyForNode(Number(slug.slice(slug.indexOf("/n") + 2)));
    if (wayKey) this.undoStack.do(new UndoableCliffWayRevert(this.osmUser, wayKey));
    else this.undoStack.do(new UndoableCliffNodeRevert(this.osmUser, slug));
  }

  #buildPromoteAreaAction(parent: DataTree, parentSlug: string): UndoablePromoteAreaToRelation | undefined {
    if (parent.feature.type === "geographic" || parent.feature.type === "relation") return undefined;
    const grandParentSlug = getParentSlug(parentSlug);
    const grandParent = grandParentSlug !== undefined ? this.tree.getReactiveNode(grandParentSlug) : undefined;
    return new UndoablePromoteAreaToRelation(
      this.osmUser,
      parent as DataTree<OsmFeature>,
      parentSlug,
      grandParent,
      grandParentSlug,
    );
  }

  /** Moves an OSM node/area/gym to a different parent (geographic region or area relation). */
  reparentNode(itemSlug: string, newParentSlug: string): string | undefined {
    const oldParentSlug = getParentSlug(itemSlug);
    if (oldParentSlug === undefined || oldParentSlug === newParentSlug) return itemSlug;
    if (newParentSlug === itemSlug || newParentSlug.startsWith(`${itemSlug}/`)) return undefined;

    const node = this.tree.getReactiveNode(itemSlug);
    const oldParent = this.tree.getReactiveNode(oldParentSlug);
    const newParent = this.tree.getReactiveNode(newParentSlug);
    if (!node || !oldParent || !newParent || node.feature.type === "geographic") return undefined;

    const promote = this.#buildPromoteAreaAction(newParent, newParentSlug);
    const reparent = new UndoableReparentNode(
      this.osmUser,
      this.tree,
      node as DataTree<OsmFeature>,
      itemSlug,
      oldParent,
      oldParentSlug,
      newParent,
      newParentSlug,
    );
    this.undoStack.do(promote ? new UndoableGroup([promote, reparent]) : reparent);
    // Moving a route into (or out of) an area can flip its kind (issue #571)
    this.syncAreaKind(oldParentSlug);
    this.syncAreaKind(newParentSlug);
    return reparent.newSlug;
  }

  /**
   * Creates a new sector under the common parent (or `targetParentSlug`) and moves all selected
   * OSM items into it as a single undoable operation.
   */
  createSectorWithItems(itemSlugs: string[], name?: string, targetParentSlug?: string): string | undefined {
    const topSlugs = itemSlugs.filter((slug) => {
      const node = this.tree.getReactiveNode(slug);
      if (!node || node.feature.type === "geographic") return false;
      return !itemSlugs.some((other) => other !== slug && slug.startsWith(`${other}/`));
    });
    if (topSlugs.length === 0) return undefined;

    const parentSlug = targetParentSlug ?? commonParentSlug(topSlugs);
    if (parentSlug === undefined) return undefined;
    const parent = this.tree.getReactiveNode(parentSlug);
    if (!parent) return undefined;

    this.undoStack.beginGroup();
    const sectorSlug = this.createArea(parent, parentSlug, name?.trim() || undefined);
    const sectorNode = this.tree.getReactiveNode(sectorSlug);
    if (sectorNode) {
      for (const slug of topSlugs) {
        this.reparentNode(slug, sectorSlug);
      }
    }
    this.undoStack.endGroup();
    return sectorSlug;
  }

  #filterTopLevelOsmSlugs(itemSlugs: string[]): string[] {
    return itemSlugs.filter((slug) => {
      const node = this.tree.getReactiveNode(slug);
      if (!node || node.feature.type === "geographic") return false;
      return !itemSlugs.some((other) => other !== slug && slug.startsWith(`${other}/`));
    });
  }

  /** Moves multiple selected OSM items into an existing target parent (geographic region or area). */
  moveItemsToParent(itemSlugs: string[], targetParentSlug: string): string[] {
    const topSlugs = this.#filterTopLevelOsmSlugs(itemSlugs);
    if (topSlugs.length === 0) return [];
    const targetParent = this.tree.getReactiveNode(targetParentSlug);
    if (!targetParent) return [];
    // Items cannot be moved into geographic regions: their placement is derived from the
    // boundary data, so it would be lost on rebuild.
    if (targetParent.feature.type === "geographic") return [];

    this.undoStack.beginGroup();
    const promote = this.#buildPromoteAreaAction(targetParent, targetParentSlug);
    if (promote) this.undoStack.do(promote);
    const moved: string[] = [];
    for (const slug of topSlugs) {
      const nextSlug = this.reparentNode(slug, targetParentSlug);
      if (nextSlug) moved.push(nextSlug);
    }
    this.undoStack.endGroup();
    return moved;
  }

  /** Deletes multiple selected OSM items as a single undoable step. */
  deleteNodes(itemSlugs: string[]) {
    const topSlugs = this.#filterTopLevelOsmSlugs(itemSlugs);
    if (topSlugs.length === 0) return;

    this.undoStack.beginGroup();
    const parentSlugs = new Set<string>();
    for (const slug of topSlugs) {
      const parentSlug = getParentSlug(slug);
      if (parentSlug === undefined) continue;
      const node = this.tree.getReactiveNode(slug);
      const parent = this.tree.getReactiveNode(parentSlug);
      if (!node || !parent || node.feature.type === "geographic") continue;
      parentSlugs.add(parentSlug);
      this.undoStack.do(
        new UndoableNodeDelete(this.osmUser, this.tree, node as DataTree<OsmFeature>, slug, parent, parentSlug),
      );
    }
    this.undoStack.endGroup();
    // Deleting the last route of a crag turns it back into an area (issue #571)
    for (const parentSlug of parentSlugs) this.syncAreaKind(parentSlug);
  }

  /** Converts grades of all selected graded routes to `targetScaleId` in one undoable step. */
  bulkChangeGradingScale(itemSlugs: string[], targetScaleId: ScaleId): number {
    const targetScale = getScale(targetScaleId);
    const targetTagKey = scaleIdToTag(targetScaleId);
    if (!targetScale || !targetTagKey) return 0;

    let updated = 0;
    this.undoStack.beginGroup();
    for (const slug of itemSlugs) {
      const node = this.tree.getReactiveNode(slug);
      const feature = node?.feature;
      if (!feature || feature.type === "geographic" || !feature.tags) continue;
      const grade = getGrade(feature.tags);
      if (!grade || grade.v.scale === "unknown") continue;
      const converted = convertGrade(grade.v.v, grade.v.scale, targetScale);
      if (!converted) continue;

      if (grade.source !== targetTagKey) {
        this.deleteTag(slug, grade.source);
      }
      this.setTag(slug, targetTagKey, converted);
      updated++;
    }
    this.undoStack.endGroup();
    return updated;
  }

  /** Sets `climbing:<styleKey>=yes` (optionally replacing other primary climbing styles) across selected items. */
  bulkSetClimbingType(itemSlugs: string[], styleKey: string, replaceExisting = true): number {
    const primaryStyleKeys: Key[] = [
      "climbing:sport",
      "climbing:boulder",
      "climbing:trad",
      "climbing:aid",
      "climbing:ice",
      "climbing:mixed",
      "climbing:dry",
      "climbing:toprope",
      "climbing:deepwater",
    ];
    const targetKey = `climbing:${styleKey}` as Key;
    let updated = 0;

    this.undoStack.beginGroup();
    for (const slug of itemSlugs) {
      const node = this.tree.getReactiveNode(slug);
      const feature = node?.feature;
      if (!feature || feature.type === "geographic") continue;
      if (replaceExisting) {
        for (const k of primaryStyleKeys) {
          if (k !== targetKey && feature.tags?.[k] !== undefined) {
            this.deleteTag(slug, k);
          }
        }
      }
      this.setTag(slug, targetKey, "yes");
      updated++;
    }
    this.undoStack.endGroup();
    return updated;
  }

  findOsmItemById(id: string): { item: DataTree<OsmFeature>; slug: string } | undefined {
    const pending = [{ item: this.tree.root, slug: "" }];
    const visited = new Set<DataTree>();

    while (pending.length > 0) {
      const current = pending.pop()!;
      if (visited.has(current.item)) continue;
      visited.add(current.item);

      const feature = current.item.feature;
      if (feature.type !== "geographic" && `${feature.type}-${feature.id}` === id) {
        return { item: current.item as DataTree<OsmFeature>, slug: current.slug };
      }

      for (const [childSlug, child] of Object.entries(current.item.children ?? {})) {
        pending.push({ item: child, slug: childSlug });
      }
    }
  }

  reorderRelationChildren(parentSlug: string, type: "route" | "area", orderedSlugs: string[]) {
    const parent = this.tree.getReactiveNode(parentSlug);
    if (!parent || parent.feature.type !== "relation") return;
    const relation = parent.feature;

    const slugByIdentifier = new Map<string, string>();
    for (const [childSlug, child] of Object.entries(parent.children ?? {})) {
      if (child.feature.type !== "geographic" && featureToType(child.feature) === type) {
        slugByIdentifier.set(getStaticIdentifier(child.feature.type, child.feature.id), childSlug);
      }
    }

    const orderedSlugSet = new Set(orderedSlugs);
    const memberPositions: number[] = [];
    const membersBySlug = new Map<string, OsmRelation["members"]>();
    parent.feature.members.forEach((member, index) => {
      const childSlug = slugByIdentifier.get(getStaticIdentifier(member.type as BasicOsmType, member.ref));
      if (!childSlug || !orderedSlugSet.has(childSlug)) return;
      memberPositions.push(index);
      const members = membersBySlug.get(childSlug) ?? [];
      members.push(member);
      membersBySlug.set(childSlug, members);
    });

    const orderedMembers = orderedSlugs.flatMap((childSlug) => membersBySlug.get(childSlug) ?? []);
    if (memberPositions.length === 0 || memberPositions.length !== orderedMembers.length) return;

    const nextMembers = [...relation.members];
    memberPositions.forEach((position, index) => {
      nextMembers[position] = orderedMembers[index]!;
    });
    if (nextMembers.every((member, index) => sameRelationMember(member, relation.members[index]!))) return;

    this.undoStack.do(
      new UndoableRelationMembersSet(this.osmUser, parent as DataTree<OsmRelation>, parentSlug, nextMembers),
    );
  }

  /** Reset a feature to before it was modified by the user */
  resetFeature(targetSlug: string) {
    const node = this.tree.getReactiveNode(targetSlug);
    const feature = node?.feature;
    if (!feature || feature.type === "geographic") return;

    // A created feature has no initial state to restore: reverting it deletes it outright, and
    // detaches it from every relation it had been added to, so no impossible change referencing
    // the dropped creation stays pending (issue #648)
    if (this.osmUser.changes.get(targetSlug)?.initial === undefined) {
      this.undoStack.do(new UndoableNodeCreateRevert(this.osmUser, this.tree, node as DataTree<OsmFeature>, targetSlug));
      const parentSlug = getParentSlug(targetSlug);
      if (parentSlug !== undefined) this.syncAreaKind(parentSlug);
      return;
    }

    this.undoStack.do(new UndoableFeatureSet(this.osmUser, node as DataTree<OsmFeature>, targetSlug, undefined));
  }

  /**
   * Reverts any pending OSM edit from the review dialog (issue #791): every pending change is
   * individually trashable there, whichever kind of feature it touches. Features loaded in this
   * page's tree go through {@link resetFeature}, cliffs and boulders through
   * {@link revertCliffChange}, route way nodes through their pending move (they live outside of
   * the data tree, issues #375 and #392), and everything else — edits made on another page or
   * region, whose feature is not loaded here — through its change entry alone.
   */
  revertPendingChange(slug: string) {
    if (this.tree.getReactiveNode(slug)) {
      this.resetFeature(slug);
      return;
    }
    if (/^(cliff|rock)\//.test(slug)) {
      this.revertCliffChange(slug);
      return;
    }
    this.undoStack.do(
      slug.startsWith("way-node/")
        ? new UndoableWayNodeRevert(this.osmUser, slug)
        : new UndoableChangeEntryRevert(this.osmUser, slug),
    );
  }
}

export function commonParentSlug(slugs: string[]): string | undefined {
  const parentParts = slugs
    .map((slug) => getParentSlug(slug))
    .filter((p): p is string => p !== undefined)
    .map((p) => (p === "" ? [] : p.split("/")));
  if (parentParts.length === 0) return undefined;
  const first = parentParts[0]!;
  let shared = first.length;
  for (const parts of parentParts.slice(1)) {
    shared = Math.min(shared, parts.length);
    for (let i = 0; i < shared; i++) {
      if (parts[i] !== first[i]) {
        shared = i;
        break;
      }
    }
  }
  return first.slice(0, shared).join("/");
}

export const [getAppState, setAppState] = createContext<AppState>();
