<script lang="ts">
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import { getColorFromLevel } from "#lib/data/network/grade.js";
  import type { SectorStats } from "@bloknote/osm-climbing";
  import { registerStatTotal, statTotalMax } from "./mini-sector-stats-shared.svelte.js";
  import { barsFromStats, statBarsCache, storeStatBars } from "#lib/data/stat-bars-cache.js";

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

  // Single stacked bar colored by difficulty (issue #591): a vertical histogram is unreadable at
  // this size, and the easy→hard colors make the grade distribution readable at a glance. Every
  // climb — route, boulder, ice climb, via ferrata — aggregates into the coarse difficulty level
  // of its own grading system (difficultyLevel), and each level carries one fixed color (issue
  // #762 followup): the reference ranks of the different families are not comparable, so coloring
  // them directly read every ice climb as easy.
  const segments = $derived.by(() => {
    const total = bars?.total ?? 0;
    if (total === 0) return [];
    return (bars?.levels ?? [])
      .map((count, level) => ({ level, count }))
      .filter((segment) => segment.count > 0)
      .map((segment) => ({
        key: String(segment.level),
        share: (segment.count / total) * 100,
        color: getColorFromLevel(segment.level),
      }));
  });

  /** The family most of the climbs belong to, shown as a symbol next to the count (issue #730) */
  const sum = (levels: number[] | undefined) => (levels ?? []).reduce((a, b) => a + b, 0);
  const mostlyIce = $derived(sum(bars?.iceLevels) * 2 > (bars?.total ?? 0));
  const mostlyViaFerrata = $derived(sum(bars?.viaFerrataLevels) * 2 > (bars?.total ?? 0));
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
          {#each segments as segment (segment.key)}
            <div style:width="{segment.share}%" style:background-color={segment.color}></div>
          {/each}
        </div>
      </div>
      <span class="text-xs tabular-nums text-muted-foreground">{bars?.total ?? 0}</span>
      {#if mostlyIce}
        <span class="icon-[lucide--snowflake] shrink-0 size-3.5 text-cyan-500" title="Mostly ice climbs" aria-label="Mostly ice climbs"></span>
      {:else if mostlyViaFerrata}
        <span class="icon-[lucide--cable] shrink-0 size-3.5 text-muted-foreground" title="Mostly via ferratas" aria-label="Mostly via ferratas"></span>
      {/if}
    </div>
  {/if}
{:else}
  <!-- Still being computed (issue #635): a pulsing placeholder instead of an empty cell -->
  <div class="flex items-center gap-1.5" aria-label="Computing the climbing statistics">
    <div class="h-2.5 w-24 animate-pulse rounded-xs bg-muted"></div>
    <span class="text-xs tabular-nums text-muted-foreground">…</span>
  </div>
{/if}

