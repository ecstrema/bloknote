import { error } from "@sveltejs/kit";
import type { DataJSON } from "@bloknote/common";
import { dataClient } from "./network/data-client.js";
import { dataTreeFromJsonRecord } from "./parse/data.js";
import { getParentSlugs } from "#lib/helpers/slug.js";
import type { DataJSONRecord, DataTree } from "#lib/types.js";

export interface WorldData {
  currentItem: DataTree;
  additionalData: DataJSONRecord;
}

/**
 * Loads a world element, its children and its breadcrumb ancestors, all in parallel. Shared by
 * the root layout and the world layout, which both run on the world pages (issue #497).
 */
export async function worldData(slug: string, fetch: typeof globalThis.fetch): Promise<WorldData> {
  // Start all fetching at the same time
  const promises = {
    self: fetchData(slug),
    children: fetchChildren(slug),
    parents: getParents(getParentSlugs(slug)),
  };

  const self = await promises.self;
  if (!self) {
    error(404, `Could not find item ${slug}`);
  }

  const result: WorldData = {
    currentItem: { feature: self },
    additionalData: await promises.parents,
  };

  const children = await promises.children;
  if (children) {
    result.currentItem.children = dataTreeFromJsonRecord(children);
    result.currentItem.childrenFetched = true;
  }

  return result;

  async function getParents(breadcrumbSlugs: string[]): Promise<DataJSONRecord> {
    const entries = await Promise.all(
      breadcrumbSlugs.map(async (slug) => [slug, await fetchData(slug)] as const),
    );
    return Object.fromEntries(entries.filter((entry): entry is [string, DataJSON] => entry[1] !== undefined));
  }

  async function fetchChildren(slug: string): Promise<DataJSONRecord | undefined> {
    try {
      // Pass SvelteKit's fetch to the dataClient for SSR compatibility
      return await dataClient.getChildren(slug, fetch);
    } catch (e) {
      console.warn(`Failed to fetch children for slug: ${slug}`, e);
      return undefined;
    }
  }

  async function fetchData(slug: string): Promise<DataJSON | undefined> {
    try {
      return await dataClient.getNode(slug, fetch);
    } catch {
      console.warn(`Failed to fetch data for slug: ${slug}`);
      return undefined;
    }
  }
}
