<script lang="ts">
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import { getDefaultGradingScales } from "#lib/data/parse/region-grading.js";
  import { getColorFromReference } from "#lib/data/network/grade.js";
  import type { SectorStats } from "@bloknote/osm-climbing";
  import { STAT_STYLE_COLORS } from "@bloknote/osm-climbing";
  import { registerStatTotal, statTotalMax } from "./mini-sector-stats-shared.svelte.js";
  import { statBarsCache, storeStatBars, type CachedStatBars } from "#lib/data/stat-bars-cache.js";

  let {
    slug,
    stats: providedStats,
    onmouseenter,
    onmouseleave,
  }: {
    slug: string;
    /** Precomputed stats (the printed guide computes them from its collected routes, issue #598);
     * without it the stats are computed from the local database */
    stats?: SectorStats;
    onmouseenter?: (event: MouseEvent) => void;
    onmouseleave?: (event: MouseEvent) => void;
  } = $props();

  let fetchedStats = $state.raw<SectorStats>();

  $effect(() => {
    if (providedStats) return;
    const target = slug;
    const currentVersion = localDb.ready ? localDb.dataVersion : undefined;
    fetchedStats = localDb.cachedSubtreeStats(target)?.stats;
    if (!localDb.ready) return;
    // A persisted bar stands in for the whole subtree walk after a reload (issue #635); the walk
    // only runs again once the dataset version changed and the in-memory cache is empty
    if (currentVersion && statBarsCache(currentVersion, target)) return;
    let cancelled = false;
    localDb
      .getSubtreeStats(target)
      .then((result) => {
        if (!cancelled) fetchedStats = result.stats;
      })
      .catch((error: unknown) => console.error("Failed to load mini climbing statistics:", error));
    return () => {
      cancelled = true;
    };
  });

  const stats = $derived(providedStats ?? fetchedStats);

  // -------------------------------------------------------------------------------------------
  // Relative sizing, computing state and persistence (issue #635): the bar is sized against the
  // biggest children count on the page, shows that it is still being computed, and is restored
  // from a persistent cache on reload instead of recomputing the whole subtree walk.
  // -------------------------------------------------------------------------------------------

  const version = $derived(localDb.ready ? localDb.dataVersion : undefined);

  /** Bands and total from full stats; the ice-family climbs are counted apart, so the bar can
   * color them with the ice color instead of the route difficulty colors (issue #700) */
  function barsFromStats(s: SectorStats): CachedStatBars {
    const bands = new Array<number>(BAND_COUNT).fill(0);
    const iceBands = new Array<number>(BAND_COUNT).fill(0);
    for (const discipline of s.disciplines) {
      for (const style of discipline.styles) {
        const ice = style.style === "ice" || style.style === "mixed" || style.style === "dry";
        for (const [rank, count] of Object.entries(style.grades)) {
          const band = Math.floor(Number(rank) / BAND_SIZE);
          if (band >= 0 && band < BAND_COUNT) {
            bands[band] = (bands[band] ?? 0) + count;
            if (ice) iceBands[band] = (iceBands[band] ?? 0) + count;
          }
        }
      }
    }
    return { total: s.total, bands, iceBands };
  }

  const cachedBars = $derived.by(() => {
    if (providedStats || stats || !version || !localDb.ready) return undefined;
    return statBarsCache(version, slug);
  });

  const bars = $derived(providedStats ? barsFromStats(providedStats) : stats ? barsFromStats(stats) : cachedBars);

  $effect(() => {
    const current = bars;
    const currentVersion = version;
    if (!current || !currentVersion || providedStats) return;
    storeStatBars(currentVersion, slug, current);
  });

  $effect(() => {
    registerStatTotal(slug, bars?.total ?? 0);
    return () => registerStatTotal(slug, 0);
  });

  const maxTotal = $derived(statTotalMax());

  /** Logarithmic width share (issue #682): a 10x bigger child gets a visibly wider bar, not 10x wider.
   * Pure log(total)/log(max) without a +1 shift, so the difference between bars stays pronounced
   * (a count of 10 is exactly half the width of 100, a third of 1000). */
  const logWidthShare = $derived.by(() => {
    const total = bars?.total ?? 0;
    if (total === 0 || maxTotal <= 0) return 100;
    return Math.max((Math.log(total) / Math.log(maxTotal)) * 100, 4);
  });

  // Fixed shared axis (issue #502): grades are aggregated into the same reference-rank bands for
  // every chart, so all bars have the same width and position from row to row. The axis spans
  // 0..120, covering every route and boulder scale (DIFFICULTY_RANGE max, with headroom).
  const BAND_SIZE = 5;
  const BAND_COUNT = 24;

  // Single stacked bar colored by difficulty (issue #591): a vertical histogram is unreadable at
  // this size, and the easy→hard colors make the grade distribution readable at a glance. The
  // region's route scale maps the shared reference ranks to the difficulty colors (route and
  // boulder ranges overlap enough for a preview).
  const scale = $derived(getDefaultGradingScales(slug).route);

  const segments = $derived.by(() => {
    const total = bars?.total ?? 0;
    if (total === 0) return [];
    return (bars?.bands ?? [])
      .map((count, band) => {
        const ice = bars?.iceBands?.[band] ?? 0;
        return {
          count,
          ice,
          normalShare: ((count - ice) / total) * 100,
          iceShare: (ice / total) * 100,
          reference: band * BAND_SIZE + BAND_SIZE / 2,
        };
      })
      .filter((segment) => segment.count > 0);
  });
</script>

{#if providedStats || stats || cachedBars}
  {#if (bars?.total ?? 0) === 0}
    <span class="text-xs text-muted-foreground">No routes</span>
  {:else}
    <div class="flex items-center gap-1.5" role="group" aria-label="Climbs by difficulty" {onmouseenter} {onmouseleave}>
      <div class="flex h-2.5 w-24 overflow-hidden rounded-xs bg-muted/40" role="img" aria-label="{bars?.total ?? 0} climbs by difficulty">
        <!-- The bar spans the width proportional to the children count, relative to the biggest
             one computed on the page (issue #635), on a logarithmic scale (issue #682): a 10x
             bigger sector would otherwise dwarf every other bar -->
        <div class="flex h-full overflow-hidden rounded-xs" style:width="{logWidthShare}%">
          {#each segments as segment (segment.reference)}
            <!-- The ice-family climbs wear the ice color instead of the difficulty colors, so an
                 ice area is not rendered as an easy route area (issue #700) -->
            {#if segment.normalShare > 0}
              <div style:width="{segment.normalShare}%" style:background-color={getColorFromReference(segment.reference, scale)}></div>
            {/if}
            {#if segment.iceShare > 0}
              <div style:width="{segment.iceShare}%" style:background-color={STAT_STYLE_COLORS.ice}></div>
            {/if}
          {/each}
        </div>
      </div>
      <span class="text-xs tabular-nums text-muted-foreground">{bars?.total ?? 0}</span>
    </div>
  {/if}
{:else}
  <!-- Still being computed (issue #635): a pulsing placeholder instead of an empty cell -->
  <div class="flex items-center gap-1.5" aria-label="Computing the climbing statistics">
    <div class="h-2.5 w-24 animate-pulse rounded-xs bg-muted"></div>
    <span class="text-xs tabular-nums text-muted-foreground">…</span>
  </div>
{/if}

