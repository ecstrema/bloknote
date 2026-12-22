/**
 * Persistent cache of the subtree statistics (issue #635): the tiny stat bars of the areas table
 * (total + per-band counts) are kept in localStorage keyed by the dataset version, so reloading
 * the page shows the bars right away instead of recomputing every subtree walk. The page charts
 * persist their full SectorStats the same way (issue #709): after a reload they render without
 * the walk, which only re-runs once the dataset version changed or a local edit invalidated the
 * subtree.
 */
import { getParentSlug } from "#lib/helpers/slug.js";
import type { SectorStats } from "@bloknote/osm-climbing";

export interface CachedStatBars {
  /** Number of climbs in the subtree */
  total: number;
  /** Climb counts per shared reference-rank band, the segments of the stacked bar */
  bands: number[];
  /** Ice-family climbs (ice, mixed, dry tooling) per band: their ranks are on the ice scales, not
   * the route ones (issues #700, #730); undefined in bars persisted before it existed */
  iceBands?: number[];
  /** Via ferratas per band, ranked on the via ferrata scales (issue #730) */
  viaFerrataBands?: number[];
  /** Full subtree stats, persisted by the page charts: they render from it after a reload
   * instead of recomputing the walk */
  stats?: SectorStats;
}

/** Fixed shared axis (issue #502): grades are aggregated into the same reference-rank bands for
 * every chart, so all bars have the same width and position from row to row. The axis spans
 * 0..120, covering every route and boulder scale (DIFFICULTY_RANGE max, with headroom). */
export const BAND_SIZE = 5;
export const BAND_COUNT = 24;

/** Bands and total from full stats; the ice-family climbs and the via ferratas are counted apart,
 * so the bar colors them on the difficulty range of their own scales (issues #700, #730) */
export function barsFromStats(s: SectorStats): CachedStatBars {
  const bands = new Array<number>(BAND_COUNT).fill(0);
  const iceBands = new Array<number>(BAND_COUNT).fill(0);
  const viaFerrataBands = new Array<number>(BAND_COUNT).fill(0);
  for (const discipline of s.disciplines) {
    for (const style of discipline.styles) {
      const ice = style.style === "ice" || style.style === "mixed" || style.style === "dry";
      const family = ice ? iceBands : style.style === "viaferrata" ? viaFerrataBands : undefined;
      for (const [rank, count] of Object.entries(style.grades)) {
        const band = Math.floor(Number(rank) / BAND_SIZE);
        if (band >= 0 && band < BAND_COUNT) {
          bands[band] = (bands[band] ?? 0) + count;
          if (family) family[band] = (family[band] ?? 0) + count;
        }
      }
    }
  }
  return { total: s.total, bands, iceBands, viaFerrataBands };
}

/** The persisted full stats of a slug for the given dataset version, when the page charts stored
 * them (issue #709) */
export function statStatsCache(version: string, slug: string): SectorStats | undefined {
  return load()[version]?.[slug]?.stats;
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

/** Drops the persisted stats of a subtree, and of its ancestors which fold it into their
 * aggregates: the local working copy changed under them */
export function invalidateStatBars(slug: string) {
  try {
    const all = load();
    const version = Object.keys(all)[0];
    if (!version) return;
    const entries = all[version]!;
    for (const key of Object.keys(entries)) {
      if (key === slug || key.startsWith(`${slug}/`)) delete entries[key];
    }
    for (let parent = getParentSlug(slug); parent !== undefined; parent = getParentSlug(parent)) {
      delete entries[parent];
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ [version]: entries }));
  } catch {
    // Storage unavailable: nothing to invalidate
  }
}