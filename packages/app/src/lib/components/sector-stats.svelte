<script lang="ts">
  import { building } from "$app/env";
  import type { ScaleId } from "@bloknote/holy-grade";
  import {
    type GradeBin,
    type SectorStats as Stats,
    type StatGradeType,
    type StatStyleKey,
  } from "@bloknote/osm-climbing";
  import GradeHistogram from "./charts/grade-histogram.svelte";
  import { disciplineLabel, disciplineScale } from "./charts/discipline-meta.svelte.js";
  import Loader from "./ui/loader.svelte";
  import { Button } from "./ui/button/index.js";
  import { getAppState } from "#lib/data/app-state.js";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import { barsFromStats, statBarsCache, statStatsCache, storeStatBars } from "#lib/data/stat-bars-cache.js";
  import { sectorChartFilter } from "#lib/data/sector-chart-filter.svelte.js";
  import { showToast } from "#components/toasts.svelte.js";
  import { errorText } from "#lib/helpers/errors.js";
  import plural from "../../locales/plural.js";
  import { i18n } from "#lib/i18n.svelte.js";
  import { fetchLatestDataUpdate } from "#lib/data/network/data-update.js";

  let {
    slug,
    compact = false,
  }: {
    slug: string;
    compact?: boolean;
  } = $props();

  const appState = getAppState();

  let stats = $state.raw<Stats | undefined>();
  let error = $state<string | undefined>();
  let loading = $state(false);

  /** Size of the published dataset, shown on the manual download button (issue #705). Only fetched
   * when the charts cannot be computed: regular visits already get data-version.json from the
   * layout update check, and a failed fetch just hides the size. */
  let datasetSize = $state<number>();
  let sizeFetched = false;
  $effect(() => {
    if (building || localDb.ready || localDb.status === "downloading" || sizeFetched) return;
    sizeFetched = true;
    fetchLatestDataUpdate().then((update) => {
      datasetSize = update?.ndjsonBytes ?? update?.bytes;
    });
  });

  function datasetSizeLabel(): string {
    if (!datasetSize) return "";
    return ` (~${Math.max(1, Math.round(datasetSize / 1_000_000))} MB)`;
  }

  function showNotice(label: string) {
    showToast(`No ${label} climbs in this place.`);
  }

  function selectUngraded() {
    void sectorChartFilter.toggle(
      { slug, scale: disciplineScale("route", slug), ungraded: true },
      stats?.ungraded,
      compact,
    );
  }

  function selectGyms() {
    void sectorChartFilter.toggle({ slug, scale: disciplineScale("route", slug), gyms: true }, stats?.gyms, compact);
  }

  const hasCharts = $derived(
    stats?.disciplines.some((discipline) =>
      discipline.styles.some((style) => Object.keys(style.grades).length > 0),
    ) ?? false,
  );

  function selection(type: StatGradeType, bin: GradeBin, style?: StatStyleKey, count?: number) {
    void sectorChartFilter.toggle({ slug, gradeType: type, scale: disciplineScale(type, slug), bin, style }, count, compact);
  }

  $effect(() => {
    if (!compact) sectorChartFilter.setScope(slug);
    const revision = appState.osmUser.statsRevision;
    if (building || !localDb.ready) {
      stats = undefined;
      error = undefined;
      loading = false;
      return;
    }
    void revision;
    // A persisted copy stands in for the whole subtree walk after a reload (issue #709, the same
    // policy as the area-table bars of issue #635): the walk only re-runs once the dataset version
    // changed or a local edit invalidated the subtree caches. Resolved into a local before the
    // writes: the effect must not read the stats it assigns, a freshly parsed persisted object
    // would retrigger it forever.
    const version = localDb.dataVersion;
    const resolved = localDb.cachedSubtreeStats(slug)?.stats
      ?? (version ? statStatsCache(version, slug) : undefined);
    stats = resolved;
    let cancelled = false;
    loading = !resolved;
    error = undefined;
    if (resolved) return;
    localDb
      .getSubtreeStats(slug)
      .then((result) => {
        if (cancelled) return;
        stats = result.stats;
        // Persisted for the next reload: the charts then render without the walk
        if (version) storeStatBars(version, slug, { ...barsFromStats(result.stats), stats: result.stats });
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        console.error("Failed to compute climbing statistics", cause);
        error = cause instanceof Error ? cause.message : "Failed to compute climbing statistics";
      })
      .finally(() => {
        if (!cancelled) loading = false;
      });
    return () => {
      cancelled = true;
    };
  });

  $effect(() => {
    const currentSlug = slug;
    return () => {
      if (!compact && sectorChartFilter.selection?.slug === currentSlug) sectorChartFilter.clear();
    };
  });
</script>

<svelte:boundary onerror={(error) => console.error("The graphs failed to render:", error)}>
  {#snippet failed(error, reset)}
    <div class="flex flex-col gap-2 rounded-md border border-destructive/40 p-3 text-sm">
      <p class="text-destructive">The graphs failed to render.</p>
      <details>
        <summary class="cursor-pointer text-muted-foreground underline underline-offset-2">
          Error details
        </summary>
        <pre class="mt-2 max-h-48 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">{errorText(error)}</pre>
      </details>
      <div>
        <Button size="xs" variant="outline" onclick={() => reset()}>Try again</Button>
      </div>
    </div>
  {/snippet}

  {#if error}
    <p class="rounded-md border border-destructive/40 p-3 text-sm text-destructive">{error}</p>
  {:else if loading && !stats}
  <Loader class="h-24" />
{:else if !localDb.ready && !building}
  <div class="flex flex-wrap items-center gap-2 rounded-md border border-dashed p-4 text-sm text-muted-foreground">
    <span class="icon-[lucide--database] size-4 shrink-0" aria-hidden="true"></span>
    {#if localDb.status === "downloading"}
      <span class="flex items-center gap-1.5">
        <span class="icon-[lucide--loader-circle] size-4 shrink-0 animate-spin" aria-hidden="true"></span>
        Downloading all data...
        {#if localDb.total}
          <span class="tabular-nums">{Math.min(100, Math.round((localDb.loaded / localDb.total) * 100))}%</span>
        {/if}
      </span>
    {:else}
      {#if localDb.status === "error"}
        <span class="text-destructive">The local database failed: {localDb.lastError}</span>
      {/if}
      <Button size="xs" variant="outline" onclick={() => localDb.download()}>
        Download the full database{datasetSizeLabel()}
      </Button>
      to compute the charts.
    {/if}
  </div>
{:else if stats?.total || stats?.gyms}
  <section class={compact ? "flex flex-col gap-3" : "flex flex-col gap-4 rounded-md border p-3.5"} aria-label="Climbing statistics">
    <div class="flex items-center gap-2 text-xs text-muted-foreground">
      <span class="text-sm font-semibold text-foreground">
        {plural(stats.total, ["# climb", "# climbs"], i18n.locale)}
      </span>
      {#if stats.gyms > 0}
        <Button
          size="xs"
          variant="ghost"
          aria-pressed={sectorChartFilter.selection?.gyms === true}
          onclick={selectGyms}
          title="Filter for gyms"
        >
          {plural(stats.gyms, ["# gym", "# gyms"], i18n.locale)}
        </Button>
      {/if}
      {#if stats.ungraded > 0}
        <Button
          size="xs"
          variant="ghost"
          aria-pressed={sectorChartFilter.selection?.ungraded === true}
          onclick={selectUngraded}
          title="Filter for ungraded climbs"
        >
          {stats.ungraded} ungraded
        </Button>
      {/if}
    </div>

    {#if hasCharts}
      <div class={compact ? "grid gap-3" : "grid gap-4 md:grid-cols-2 xl:grid-cols-3"}>
        {#each stats.disciplines as discipline (discipline.type)}
        {#if discipline.styles.some((style) => Object.keys(style.grades).length > 0)}
          <GradeHistogram
            stats={discipline}
            {compact}
            scale={disciplineScale(discipline.type, slug)}
            label={disciplineLabel(discipline.type)}
            selectedBin={sectorChartFilter.selection?.gradeType === discipline.type
              ? sectorChartFilter.selection.bin?.id
              : undefined}
            selectedStyle={sectorChartFilter.selection?.gradeType === discipline.type
              ? sectorChartFilter.selection.style
              : undefined}
            onselectall={(count) =>
              sectorChartFilter.toggle(
                { slug, gradeType: discipline.type, scale: disciplineScale(discipline.type, slug) },
                count,
                compact,
              )}
            onselectstyle={(style, count) =>
              sectorChartFilter.toggle(
                { slug, gradeType: discipline.type, scale: disciplineScale(discipline.type, slug), style },
                count,
                compact,
              )}
            onselectungraded={(count) =>
              sectorChartFilter.toggle(
                { slug, gradeType: discipline.type, scale: disciplineScale(discipline.type, slug), ungraded: true },
                count,
                compact,
              )}
            onselect={(bin, style, count) => selection(discipline.type, bin, style, count)}
            onempty={showNotice}
          />
        {/if}
        {/each}
      </div>
    {/if}
  </section>
{:else if stats}
  <div class={compact ? "py-3 text-sm text-muted-foreground" : "rounded-md border border-dashed p-4 text-sm text-muted-foreground"}>
    Not much climbing data here yet. Charts will appear when routes or gyms are added.
  </div>
{/if}
</svelte:boundary>
