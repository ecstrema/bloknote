/**
 * Persistent cache of the tiny stat bars of the areas table (issue #635): the bar of each area
 * (total + per-band counts) is kept in localStorage keyed by the dataset version, so reloading
 * the page shows the bars right away instead of recomputing every subtree walk.
 */
export interface CachedStatBars {
  /** Number of climbs in the subtree */
  total: number;
  /** Climb counts per shared reference-rank band, the segments of the stacked bar */
  bands: number[];
  /** Ice-family climbs (ice, mixed, dry tooling) per band, colored apart from the difficulty
   * colors (issue #700); undefined in bars persisted before it existed */
  iceBands?: number[];
}

const STORAGE_KEY = "bloknote:stat-bars";

function load(): Record<string, Record<string, CachedStatBars>> {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** The persisted bars of a slug for the given dataset version */
export function statBarsCache(version: string, slug: string): CachedStatBars | undefined {
  return load()[version]?.[slug];
}

export function storeStatBars(version: string, slug: string, bars: CachedStatBars) {
  try {
    // Only the current dataset version is kept: an update invalidates every bar at once
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ [version]: { ...load()[version], [slug]: bars } }));
  } catch {
    // Storage unavailable or full: the bars are simply recomputed next time
  }
}

/** Drops the persisted bars of a subtree: the local working copy changed under it */
export function invalidateStatBars(slug: string) {
  try {
    const all = load();
    const version = Object.keys(all)[0];
    if (!version) return;
    const entries = all[version]!;
    for (const key of Object.keys(entries)) {
      if (key === slug || key.startsWith(`${slug}/`)) delete entries[key];
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ [version]: entries }));
  } catch {
    // Storage unavailable: nothing to invalidate
  }
}