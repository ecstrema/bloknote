import { SvelteMap } from "svelte/reactivity";
import type { DataJSONRecord, DataTree } from "#lib/types.js";
import { getParentSlug } from "#lib/helpers/slug.js";
import type { AppState } from "./app-state";

export class AppDataTree {
  root: DataTree = $state(undefined as unknown as DataTree);

  /** Reactive map of slugs to their reactive DataTree nodes */
  #parentMap = new SvelteMap<string, DataTree>();

  constructor(root: DataTree) {
    this.root = root;
    this.#parentMap.set("", this.root);
  }

  /**
   * Add an existing DataTree node into the tree.
   *
   * To prevent recomputing the parent slug, it can be passed as the third argument.
   */
  integrateNodeIntoTree(element: DataTree, slug: string, parentSlug?: string) {
    const integrateChildren = (children: Record<string, DataTree>, parentNode: DataTree) => {
      if (!children || Object.keys(children).length === 0) return;
      parentNode.children ??= {};

      for (const [childSlug, childElement] of Object.entries(children)) {
        parentNode.children[childSlug] = this.#parentMap.get(childSlug) || childElement;
        this.#parentMap.set(childSlug, parentNode.children[childSlug]);
      }
    };

    const integrateSelf = (element: DataTree, slug: string, parentSlug?: string) => {
      const actualParentSlug = parentSlug ?? getParentSlug(slug);
      // The root (or an orphaned element whose parent is missing) hangs off the world root
      const parent = actualParentSlug === undefined ? undefined : this.#parentMap.get(actualParentSlug);
      if (!parent) {
        console.warn(`Parent not found for slug ${slug} (parent slug: ${actualParentSlug})`);
        return this.#parentMap.get("")!;
      }

      parent.children ??= {};
      parent.children[slug] = element;
      // Get back reactive proxy
      const reactiveSelf = parent.children[slug];
      this.#parentMap.set(slug, reactiveSelf);

      return reactiveSelf;
    };

    if (this.#parentMap.has(slug)) {
      // Fetch the existing proxy from the map
      const existingNode = this.#parentMap.get(slug)!;
      if (element.childrenFetched) existingNode.childrenFetched = true;
      integrateChildren(element.children || {}, existingNode);
      return;
    }

    const reactiveNode = integrateSelf(element, slug, parentSlug);
    integrateChildren(reactiveNode.children || {}, reactiveNode);
  }

  /**
   * Integrate the given elements into the tree.
   *
   * This manually finds the parent of each element, and adds it to the parent's children.
   *
   * This is a slow function, because it needs to sort the elements by depth, and then find the parent for each element. Prefer using other functions such as {@link AppState.fetchChildren} whenever possible, which are much faster. These already know the depth and parent, and can use a fast path to add children to the tree.
   *
   * This does not set the {@link DataTree.childrenFetched} flag, so use fetchChildren to fetch children instead.
   **/
  integrateElementsIntoTree(elements: DataJSONRecord) {
    // We need to sort the slugs to ensure that parents are processed before children. This way, we can always find the parent in the parentMap when processing a child.
    const sortedEntries = Object.entries(elements)
      .filter(([slug, _d]) => !this.#parentMap.has(slug)) // only process slugs that are not already in the parentMap: they have already been added
      .map(([childSlug, data]) => {
        const depth = childSlug.split("/").length;
        return [childSlug, data, depth, getParentSlug(childSlug) ?? ""] as const;
      })
      .sort(([_ka, _va, depthA], [_kb, _vb, depthB]) => depthA - depthB);

    for (const [childSlug, data, _depth, parentSlug] of sortedEntries) {
      const parent = this.#parentMap.get(parentSlug);
      if (!parent) continue;

      if (!parent.children) parent.children = {};

      parent.children[childSlug] = { feature: data };
      // We NEED to get it back from parent.children, because that gives us back the proxy, and not the raw object. This is important for reactivity.
      this.#parentMap.set(childSlug, parent.children[childSlug]);
    }
  }

  setReactiveNode(slug: string, node: DataTree) {
    this.#parentMap.set(slug, node);
  }

  deleteReactiveNode(slug: string) {
    this.#parentMap.delete(slug);
  }

  getReactiveNode(slug: string): DataTree | undefined {
    return this.#parentMap.get(slug);
  }

  getParentReactiveNode(slug: string): DataTree | undefined {
    const s = getParentSlug(slug);
    if (s) return this.getReactiveNode(s);
  }

  /**
   * Replays a persisted OSM change onto this page's tree, including pending deletions. The change
   * is only applied when the node at `slug` still holds the OSM element the change was made on
   * (issue #585): slugs are name-based, and a dataset update or a rename can move elements
   * around, so a blind replay would delete or overwrite an unrelated feature sitting at the slug.
   */
  applyFeatureChange(slug: string, feature: DataTree["feature"] | undefined, initial?: DataTree["feature"]) {
    const node = this.#parentMap.get(slug);
    const expected = feature ?? initial;
    if (
      node &&
      expected &&
      node.feature.type !== "geographic" &&
      (node.feature.type !== expected.type || node.feature.id !== expected.id)
    ) {
      return; // Stale slug: the edited element is elsewhere now, this node is unrelated
    }
    if (feature) {
      if (node) node.feature = feature;
      return;
    }
    if (!node) return;
    const parentSlug = getParentSlug(slug);
    if (parentSlug === undefined) return;
    const parent = this.#parentMap.get(parentSlug);
    if (parent?.children) delete parent.children[slug];
    for (const candidate of this.#parentMap.keys()) {
      if (candidate === slug || candidate.startsWith(`${slug}/`)) this.#parentMap.delete(candidate);
    }
  }
}
