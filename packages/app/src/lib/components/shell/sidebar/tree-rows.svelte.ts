import { SvelteSet } from "svelte/reactivity";
import type { DataTree } from "#lib/types.js";
import { featureToType } from "#lib/data/parse/data.js";
import { getSidebarChildren, type SearchFilter } from "./utils";

/** One sidebar row: the menu buttons are h-6.5 and the sub lists have no gaps */
export const ROW_HEIGHT = 26;
/** MenuSub indents by ms-2.5 + border + ps-1 = 15px per level */
export const INDENT_STEP_PX = 15;

/**
 * A row of the flattened tree: either a place, the virtual row of the cliff way selected on the
 * map (issue #798), or the pseudo row that closed a parent block in the recursive renderer (the
 * add buttons of an active-path area, or its "No children" hint).
 */
export interface SidebarTreeRow {
  kind: "node" | "addButtons" | "noChildren" | "cliff";
  slug: string;
  depth: number;
  item: DataTree;
  /** For cliff rows: the slug of the loaded relation holding the way, for the page URL (issue #798) */
  holderSlug?: string;
}

/**
 * Open/closed state of the tree folders, shared app-wide instead of living inside the row
 * components (issue #529): the flat row list is computed from it, so rows can mount and unmount
 * with the scroll viewport without losing which folders are open.
 */
export const sidebarOpenNodes = new SvelteSet<string>();

export function toggleSidebarNode(slug: string) {
  if (sidebarOpenNodes.has(slug)) sidebarOpenNodes.delete(slug);
  else sidebarOpenNodes.add(slug);
}

/** Whether a row can hold children at all: routes and gyms are leaves in the tree */
export function isTreeBranch(item: DataTree): boolean {
  const type = featureToType(item.feature);
  return type !== "route" && type !== "gym";
}

/**
 * Flattens the visible tree into rows, in display order: expanded folders contribute their
 * children right after them, and every expanded parent block ends with its pseudo row. Reads the
 * reactive tree, the open set and the search filter: call inside a `$derived.by`.
 */
export function collectSidebarTreeRows(
  root: DataTree,
  filter: SearchFilter,
  breadcrumbSlugs: string[],
  loggedIn: boolean,
): SidebarTreeRow[] {
  const rows: SidebarTreeRow[] = [];
  walk(root, "", 0, true);
  return rows;

  function walk(item: DataTree, slug: string, depth: number, onActivePath: boolean) {
    const children = getSidebarChildren(item, slug);
    const groups = children
      ? [children.geographic, children.area, children.gym, children.route, children.other]
      : [];
    for (const group of groups) {
      for (const childSlug of group) {
        const child = item.children?.[childSlug];
        if (!child || !filter.matches(childSlug, child)) continue;
        rows.push({ kind: "node", slug: childSlug, depth, item: child });
        if (!isTreeBranch(child)) continue;
        const expanded = sidebarOpenNodes.has(childSlug) || filter.shouldExpand(childSlug);
        if (expanded) walk(child, childSlug, depth + 1, onActivePath || breadcrumbSlugs.includes(childSlug));
      }
    }
    if (loggedIn && featureToType(item.feature) === "area" && onActivePath) {
      rows.push({ kind: "addButtons", slug, depth, item });
    } else if (item.children && Object.keys(item.children).length === 0) {
      rows.push({ kind: "noChildren", slug, depth, item });
    }
  }
}
