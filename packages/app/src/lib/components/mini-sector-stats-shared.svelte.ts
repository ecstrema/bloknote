import { SvelteMap } from "svelte/reactivity";

/**
 * Shared state of the tiny stat bars in the areas table (issue #635): the bars size according
 * to the number of children of their row, relative to the biggest number computed on the page.
 * The bars themselves are persisted in `#lib/data/stat-bars-cache.ts`.
 */
const registeredTotals = new SvelteMap<string, number>();

export function registerStatTotal(slug: string, total: number) {
  if (total > 0) registeredTotals.set(slug, total);
  else registeredTotals.delete(slug);
}

/** Reads the biggest registered total; reactive through the SvelteMap reads */
export function statTotalMax(): number {
  let max = 0;
  for (const total of registeredTotals.values()) max = Math.max(max, total);
  return max;
}