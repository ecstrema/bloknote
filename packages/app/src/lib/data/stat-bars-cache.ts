/**
 * Persistent cache of the subtree statistics (issue #635): the tiny stat bars of the areas table
 * (total + per-level counts) are kept in localStorage keyed by the dataset version, so reloading
 * the page shows the bars right away instead of recomputing every subtree walk. The page charts
 * persist their full SectorStats the same way (issue #709): after a reload they render without
 * the walk, which only re-runs once the dataset version changed or a local edit invalidated the
 * subtree.
 */
import { getParentSlug } from "#lib/helpers/slug.js";
import { DIFFICULTY_LEVEL_COUNT, difficultyLevel, type SectorStats } from "@bloknote/osm-climbing";

export interface CachedStatBars {
  /** Number of climbs in the subtree */
  total: number;
  /** Climb counts per coarse difficulty level (issue #762 followup): every family aggregates on
   * the checkpoints of its own grading system (difficultyLevel), so an easy ice climb and an easy
   * route land in the same level and get the same color */
  levels: number[];
  /** Ice-family climbs (ice, mixed, dry tooling) per level: the snowflake badge (issue #730) */
  iceLevels: number[];
  /** Via ferratas per level: the cable badge (issue #730) */
  viaFerrataLevels: number[];
  /** Full subtree stats, persisted by the page charts: they render from it after a reload
   * instead of recomputing the walk */
  stats?: SectorStats;
}

/** Levels and total from full stats; each climb aggregates on the difficulty checkpoints of its
 * own grading system (issue #762 followup), and the ice-family climbs and the via ferratas are
 * counted apart too, so the bar badges them (issues #700, #730) */
export function barsFromStats(s: SectorStats): CachedStatBars {
  const levels = new Array<number>(DIFFICULTY_LEVEL_COUNT).fill(0);
  const iceLevels = new Array<number>(DIFFICULTY_LEVEL_COUNT).fill(0);
  const viaFerrataLevels = new Array<number>(DIFFICULTY_LEVEL_COUNT).fill(0);
  for (const discipline of s.disciplines) {
    for (const style of discipline.styles) {
      const family =
        style.style === "ice" || style.style === "mixed" || style.style === "dry"
          ? iceLevels
          : style.style === "viaferrata"
            ? viaFerrataLevels
            : undefined;
      for (const [rank, count] of Object.entries(style.grades)) {
        const level = difficultyLevel(Number(rank), discipline.type);
        levels[level] = (levels[level] ?? 0) + count;
        if (family) family[level] = (family[level] ?? 0) + count;
      }
    }
  }
  return { total: s.total, levels, iceLevels, viaFerrataLevels };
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

/** The persisted bars of a slug for the given dataset version. Bars persisted before the
 * difficulty-level aggregation (issue #762 followup) hold rank bands instead of levels: they are
 * dropped so the walk recomputes them in the new shape. */
export function statBarsCache(version: string, slug: string): CachedStatBars | undefined {
  const entry = load()[version]?.[slug];
  return entry?.levels ? entry : undefined;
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