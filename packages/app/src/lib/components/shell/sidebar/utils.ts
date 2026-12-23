import { featureToType, getName, type ItemType } from "#lib/data/parse/data.js";
import { getGradeReference } from "@bloknote/osm-climbing";
import type { DataTree } from "#lib/types.js";
import type { OsmFeature } from "osm-api";
import { getStaticIdentifier, type BasicOsmType } from "@bloknote/common";
import { goto } from "$app/navigation";
import { resolve } from "$app/paths";
import { page } from "$app/state";
import { getParentSlug } from "#lib/helpers/slug.js";
import { getMapCenter } from "#components/map-center.js";
import type { AppState } from "#lib/data/app-state.js";
import { getDefaultRouteCoordinates } from "#lib/data/route-location.js";
import { isRoutePartOf } from "#lib/data/parse/route-parts.js";
import { createContext } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import type { FromCurrent } from "../providers/types";

export type SortedChildren = Record<ItemType | "other", string[]>;
export type ReorderableType = "route" | "area";

export function getItemUrl(parentSlug: string, feature: OsmFeature): string {
  const pathSlug = parentSlug
    .split("/")
    .map((segment) => segment.replace(/~relation--?\d+$/, ""))
    .join("/");
  return `${resolve("/world/[...slug]", { slug: pathSlug })}?id=${feature.type}-${feature.id}`;
}

/**
 * URL of a cliff way page (issue #798): the sector path with the working-copy key (`cliff/w123`)
 * as `?id`. The key cannot collide with the OSM index ids (`way-123`) of the dataset features, so
 * a deep link always resolves to the cliff page, never to an unrelated route way.
 */
export function getCliffWayUrl(holderSlug: string, key: string): string {
  const pathSlug = holderSlug
    .split("/")
    .map((segment) => segment.replace(/~relation--?\d+$/, ""))
    .join("/");
  return `${resolve("/world/[...slug]", { slug: pathSlug })}?id=${key}`;
}

import { getBrowserUrl } from "#lib/helpers/url.js";

export { getBrowserUrl };

export function addRouteFromSidebar(appState: AppState, parent: DataTree, parentSlug: string) {
  const currentFeature = appState.currentNode.current.feature;
  const currentSlug = appState.breadcrumbs.slugs.at(-1) ?? "";
  const id = getBrowserUrl().searchParams.get("id");
  const queried =
    id && (currentFeature.type === "geographic" || `${currentFeature.type}-${currentFeature.id}` !== id)
      ? appState.findOsmItemById(id)
      : undefined;

  const coordinates = getDefaultRouteCoordinates({
    mapCenter: getMapCenter(),
    currentPage: queried ?? { item: appState.currentNode.current, slug: currentSlug },
    fallbackParent: { item: parent, slug: parentSlug },
    getNode: (s) => appState.tree.getReactiveNode(s),
  });

  const newSlug = appState.createRoute(parent, parentSlug, coordinates);
  const feature = parent.children?.[newSlug]?.feature;
  if (feature && feature.type !== "geographic") {
    void goto(getItemUrl(parentSlug, feature), { state: page.state, shallow: true, replace: true });
  }
}

export type SidebarDropPosition = "before" | "after" | "into";

interface SidebarDragState {
  parentSlug: string;
  reorderType: ReorderableType | undefined;
  slugs: string[];
}

const ORDER_STORAGE_KEY = "bloknote:sidebar-orders";
const orderOverrides = new SvelteMap<string, Partial<Record<ReorderableType, string[]>>>();
const dropTargets = new SvelteMap<string, SidebarDropPosition>();
let draggedState: SidebarDragState | undefined;

export function restoreSidebarOrders() {
  try {
    const stored = JSON.parse(localStorage.getItem(ORDER_STORAGE_KEY) ?? "{}");
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return;
    for (const [parentSlug, orders] of Object.entries(stored)) {
      if (!orders || typeof orders !== "object" || Array.isArray(orders)) continue;
      const validOrders: Partial<Record<ReorderableType, string[]>> = {};
      for (const type of ["route", "area"] as const) {
        const order = (orders as Record<string, unknown>)[type];
        if (Array.isArray(order) && order.every((slug) => typeof slug === "string")) {
          validOrders[type] = order;
        }
      }
      orderOverrides.set(parentSlug, validOrders);
    }
  } catch {
    // Unreadable settings are ignored.
  }
}

export function getSidebarChildren(item: DataTree, parentSlug: string): SortedChildren | undefined {
  const children = sortChildren(item);
  if (!children) return;
  const overrides = orderOverrides.get(parentSlug);
  return {
    ...children,
    route: applyOrder(children.route, overrides?.route),
    area: applyOrder(children.area, overrides?.area),
  };
}

export function startSidebarDrag(parentSlug: string, reorderType: ReorderableType | undefined, slugs: string[]) {
  draggedState = { parentSlug, reorderType, slugs };
  dropTargets.clear();
}

export function getSidebarDraggedSlugs(): string[] {
  return draggedState?.slugs ?? [];
}

export function canDropSidebarOrder(parentSlug: string, type: ReorderableType, slug: string): boolean {
  return (
    !!draggedState &&
    draggedState.slugs.length === 1 &&
    draggedState.parentSlug === parentSlug &&
    draggedState.reorderType === type &&
    draggedState.slugs[0] !== slug
  );
}

export function canDropSidebarInto(
  targetSlug: string,
  targetType: ItemType | "other" | undefined,
  loggedIn: boolean,
): boolean {
  if (!loggedIn || !draggedState || draggedState.slugs.length === 0) return false;
  // Geographic areas are automatically derived from the boundary data: membership would be lost on rebuild.
  if (targetType !== "area") return false;
  if (draggedState.slugs.some((s) => s === targetSlug || targetSlug.startsWith(`${s}/`))) return false;
  return draggedState.slugs.some((s) => getParentSlug(s) !== targetSlug);
}

export function getSidebarDropPosition(slug: string): SidebarDropPosition | undefined {
  return dropTargets.get(slug);
}

export function setSidebarDropPosition(slug: string, position: SidebarDropPosition) {
  if (dropTargets.size === 1 && dropTargets.get(slug) === position) return;
  dropTargets.clear();
  dropTargets.set(slug, position);
}

export function clearSidebarDropPosition(slug: string) {
  dropTargets.delete(slug);
}

export function dropSidebarChild(
  parent: DataTree,
  parentSlug: string,
  type: ReorderableType,
  targetSlug: string,
  insertAfter: boolean,
): string[] | undefined {
  if (!canDropSidebarOrder(parentSlug, type, targetSlug)) return;
  const ordered = getSidebarChildren(parent, parentSlug)?.[type];
  if (!ordered) return;

  const next = [...ordered];
  const sourceIndex = next.indexOf(draggedState!.slugs[0]!);
  const targetIndex = next.indexOf(targetSlug);
  if (sourceIndex === -1 || targetIndex === -1) return;
  const [moved] = next.splice(sourceIndex, 1);
  const insertionIndex = targetIndex + (sourceIndex < targetIndex ? -1 : 0) + (insertAfter ? 1 : 0);
  next.splice(insertionIndex, 0, moved!);

  const overrides = orderOverrides.get(parentSlug);
  if (parent.feature.type === "relation") {
    if (overrides?.[type]) {
      const { [type]: _removed, ...remaining } = overrides;
      if (Object.keys(remaining).length > 0) orderOverrides.set(parentSlug, remaining);
      else orderOverrides.delete(parentSlug);
      persistSidebarOrders();
    }
  } else {
    orderOverrides.set(parentSlug, { ...overrides, [type]: next });
    persistSidebarOrders();
  }
  return next;
}

export function endSidebarDrag() {
  draggedState = undefined;
  dropTargets.clear();
}

function applyOrder(children: string[], order: string[] | undefined): string[] {
  if (!order?.length) return children;
  const available = new Set(children);
  return [...order.filter((slug) => available.has(slug)), ...children.filter((slug) => !order.includes(slug))];
}

function persistSidebarOrders() {
  try {
    localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(Object.fromEntries(orderOverrides)));
  } catch {
    // The in-memory order still works when storage is unavailable.
  }
}

/** Sorts the children and gives back the ordered item slugs */
export function sortChildren(item: DataTree): SortedChildren | undefined {
  if (!item.children) return;

  if (item.feature.type === "relation" && Array.isArray(item.feature.members)) {
    const idToItem = getIdToItem(item);
    const result: SortedChildren = {
      geographic: [],
      route: [],
      area: [],
      gym: [],
      other: [],
    };

    const seen = new Set<string>();
    for (const member of item.feature.members) {
      const slug = idToItem[getStaticIdentifier(member.type as BasicOsmType, member.ref)];
      if (slug && !seen.has(slug)) {
        seen.add(slug);
        const child = item.children[slug]!;
        if (isRoutePartOf(child.feature, item.feature)) continue;
        const childType = featureToType(child.feature) ?? "other";
        result[childType].push(slug);
      }
    }
    return result;
  }

  const grouped = Object.groupBy(
    Object.entries(item.children).filter(([, child]) => !isRoutePartOf(child.feature, item.feature)),
    ([, child]) => featureToType(child.feature) ?? "other",
  );

  return {
    geographic: grouped.geographic?.sort(nameSort).map(([slug]) => slug) ?? [],
    route: grouped.route?.sort(routeSort).map(([slug]) => slug) ?? [],
    area: grouped.area?.sort(nameSort).map(([slug]) => slug) ?? [],
    gym: grouped.gym?.sort(nameSort).map(([slug]) => slug) ?? [],
    other: grouped.other?.sort(nameSort).map(([slug]) => slug) ?? [],
  };

  function nameSort([_aSlug, a]: [string, DataTree], [_bSlug, b]: [string, DataTree]) {
    const nameA = getName(a.feature);
    const nameB = getName(b.feature);
    return nameA && nameB ? nameA.localeCompare(nameB) : 0;
  }

  function routeSort([_aSlug, a]: [string, DataTree], [_bSlug, b]: [string, DataTree]) {
    const tagsA = (a.feature as OsmFeature).tags || {};
    const tagsB = (b.feature as OsmFeature).tags || {};
    const refA = getGradeReference(tagsA);
    const refB = getGradeReference(tagsB);
    const diff = (refB || 0) - (refA || 0);
    if (diff) return diff;
    return nameSort([_aSlug, a], [_bSlug, b]);
  }

  function getIdToItem(item: DataTree): Record<string, string> {
    const mapIdToItem: Record<string, string> = {};
    for (const [slug, data] of Object.entries(item.children ?? {})) {
      if (data.feature.type === "geographic") {
        console.error("Geographic folder inside of relation");
        continue;
      }
      mapIdToItem[getStaticIdentifier(data.feature.type, data.feature.id)] = slug;
    }
    return mapIdToItem;
  }
}

export interface SearchFilter {
  /** Whether the node is shown in the tree */
  matches: (slug: string, d: DataTree) => boolean;
  /** Whether the node holds a match, so it is opened to show it */
  shouldExpand: (slug: string) => boolean;
}

const [, setSearchFilter] = createContext<FromCurrent<SearchFilter>>();
export { setSearchFilter };
