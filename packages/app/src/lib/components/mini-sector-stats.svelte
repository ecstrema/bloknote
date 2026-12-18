<script lang="ts">
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import { getDefaultGradingScales } from "#lib/data/parse/region-grading.js";
  import { getColorFromReference } from "#lib/data/network/grade.js";
  import type { SectorStats } from "@bloknote/osm-climbing";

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
    fetchedStats = localDb.cachedSubtreeStats(target)?.stats;
    if (!localDb.ready) return;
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
    const counts = new Array<number>(BAND_COUNT).fill(0);
    for (const discipline of stats?.disciplines ?? []) {
      for (const style of discipline.styles) {
        for (const [rank, count] of Object.entries(style.grades)) {
          const band = Math.floor(Number(rank) / BAND_SIZE);
          if (band >= 0 && band < BAND_COUNT) counts[band] = (counts[band] ?? 0) + count;
        }
      }
    }
    const total = counts.reduce((sum, count) => sum + count, 0);
    return counts
      .map((count, band) => ({
        count,
        share: count / total,
        reference: band * BAND_SIZE + BAND_SIZE / 2,
      }))
      .filter((segment) => segment.count > 0);
  });
</script>

{#if segments.length > 0}
  <div class="flex items-center gap-1.5" role="group" aria-label="Climbs by difficulty" {onmouseenter} {onmouseleave}>
    <div class="flex h-2.5 w-24 overflow-hidden rounded-xs" role="img" aria-label="{stats?.total ?? 0} climbs by difficulty">
      {#each segments as segment (segment.reference)}
        <div style:width="{segment.share * 100}%" style:background-color={getColorFromReference(segment.reference, scale)}></div>
      {/each}
    </div>
    <span class="text-xs tabular-nums text-muted-foreground">{stats?.total ?? 0}</span>
  </div>
{/if}
