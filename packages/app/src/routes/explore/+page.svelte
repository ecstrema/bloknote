<script lang="ts">
  import { afterNavigate, goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { onMount } from "svelte";
  import type { DataJSON } from "@bloknote/common";
  import type { OsmFeature } from "osm-api";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import { searchState } from "#lib/components/shell/sidebar/search-state.svelte.js";
  import { getItemUrl } from "#components/shell/sidebar/utils.js";
  import {
    computeSectorStats,
    getCoordinates,
    STAT_STYLE_COLORS,
    STAT_STYLE_LABELS,
    type GradeBin,
    type StatGradeType,
    type StatStyleKey,
  } from "@bloknote/osm-climbing";
  import { getLocalizedName } from "#lib/data/parse/localized-name.js";
  import { featureToType } from "#lib/data/parse/data.js";
  import { getGrade } from "@bloknote/osm-climbing";
  import { getParentSlug } from "#lib/helpers/slug.js";
  import { pageTitle } from "#lib/page-title.js";
  import { Button } from "#components/ui/button/index.js";
  import GradeHistogram from "#components/charts/grade-histogram.svelte";
  import { gradingScales } from "#lib/data/grading-scales.svelte.js";
  import type { ScaleId } from "@bloknote/holy-grade";
  import { sectorChartFilter } from "#lib/data/sector-chart-filter.svelte.js";
  import { dataClient } from "#lib/data/network/data-client.js";
  import Loader from "#components/ui/loader.svelte";
  import SearchDialog from "#lib/components/shell/sidebar/search-dialog.svelte";

  const RETURN_STORAGE_KEY = "bloknote:explore-return";
  const ROW_HEIGHT = 34;
  const LIST_VIEWPORT = 323;
  let loadError = $state<string>();
  let searchDialogOpen = $state(false);

  onMount(() => searchState.restoreFromUrl(new URLSearchParams(page.url.search)));

  $effect(() => {
    if (!searchState.restored) return;
    const url = new URL(window.location.href);
    // A no-op write skips the goto: a replaceState during hydration is rejected by Firefox
    if (!searchState.writeToUrl(url)) return;
    void goto(url, { state: history.state, replace: true, shallow: true });
  });

  $effect(() => {
    const active = searchState.active;
    const ready = localDb.ready;
    const filters = searchState.dbFilters();
    if (!active) {
      searchState.result = undefined;
      searchState.loadMore = undefined;
      return;
    }
    if (!ready) {
      void dataClient.waitUntilLocalReady();
      return;
    }
    let cancelled = false;
    const pending: string[] = [];
    const matches = new Set<string>();
    const expand = new Set<string>();
    const search = localDb.filter(filters, (slugs) => {
      pending.push(...slugs);
      flush();
    });

    function flush(status: "searching" | "done" = "searching") {
      if (cancelled) return;
      for (const match of pending.splice(0)) {
        matches.add(match);
        let parent = getParentSlug(match);
        while (parent !== undefined) {
          expand.add(parent);
          parent = getParentSlug(parent);
        }
      }
      searchState.result = {
        matches: new Set(matches),
        visible: new Set([...matches, ...expand]),
        expand,
        status,
      };
    }

    searchState.loadMore = () => {};
    (async () => {
      try {
        let exhausted = false;
        while (!exhausted && !cancelled) {
          exhausted = await search.next();
          flush(exhausted ? "done" : "searching");
        }
      } catch (error) {
        console.error("Explore search failed:", error);
        loadError = error instanceof Error ? error.message : "Could not search the climbing data.";
      } finally {
        if (!cancelled) searchState.loadMore = undefined;
      }
    })();
    return () => {
      cancelled = true;
      search.cancel();
    };
  });

  /** All the matched elements (issue #237): the plots and the route list cover the whole query */
  let matches = $state.raw<Record<string, DataJSON>>({});
  $effect(() => {
    const slugs = searchState.result?.matches;
    if (!localDb.ready || !slugs || slugs.size === 0) {
      matches = {};
      return;
    }
    let cancelled = false;
    localDb
      .getElements([...slugs])
      .then((res) => {
        if (!cancelled) matches = res;
      })
      .catch((error: unknown) => {
        console.error("Failed to load explore matches:", error);
        if (!cancelled) loadError = error instanceof Error ? error.message : "Could not load search results.";
      });
    return () => {
      cancelled = true;
    };
  });

  const entries = $derived(Object.entries(matches).filter(([, f]) => f.type !== "geographic"));
  const features = $derived(entries.map(([, f]) => f as OsmFeature));

  const stats = $derived(computeSectorStats(features));
  const points = $derived.by(() => {
    const points = new Map<string, { lat: number; lon: number; count: number }>();
    for (const feature of features) {
      const coordinates = getCoordinates(feature);
      if (!coordinates) continue;
      const key = `${coordinates.lat.toFixed(5)},${coordinates.lon.toFixed(5)}`;
      const point = points.get(key);
      if (point) point.count++;
      else points.set(key, { ...coordinates, count: 1 });
    }
    return [...points.values()];
  });

  function displayScale(type: StatGradeType): ScaleId {
    if (type === "route" || type === "boulder") return gradingScales.effective(type) as ScaleId;
    if (type === "ice") return "WI";
    if (type === "aid") return "Aid";
    return "Huesler";
  }

  function selectChart(
    gradeType: StatGradeType,
    scale: ScaleId,
    bin?: GradeBin,
    style?: StatStyleKey,
    ungraded?: boolean,
    gyms?: boolean,
  ) {
    void sectorChartFilter.toggle({
      slug: searchState.filters.within ?? "",
      gradeType,
      scale,
      bin,
      style,
      ungraded,
      gyms,
    });
  }

  /** Every route (and graded boulder) matched by the query, in search order (issue #237) */
  const routeRows = $derived.by(() =>
    entries
      .map(([slug, data]) => {
        const feature = data as OsmFeature;
        const type = featureToType(feature);
        const isRoute = type === "route" || (type === "area" && feature.tags?.climbing === "boulder");
        if (!isRoute) return undefined;
        const parsed = getGrade(feature.tags ?? {});
        return {
          slug,
          name: getLocalizedName(feature) || "Unnamed",
          grade: parsed && parsed.v.scale !== "unknown" ? parsed.v.v : undefined,
          url: getItemUrl(getParentSlug(slug) ?? "", feature),
        };
      })
      .filter((row) => row !== undefined),
  );

  // Virtual list windowing: only the visible rows are rendered
  let scrollTop = $state(0);
  const visibleCount = $derived(Math.ceil(LIST_VIEWPORT / ROW_HEIGHT) + 2);
  const firstVisible = $derived(Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 1));

  // Back button, like the settings page: return to the page the user came from
  afterNavigate((navigation) => {
    const from = navigation.from?.url;
    if (from && !from.pathname.startsWith(resolve("/explore"))) {
      try {
        sessionStorage.setItem(RETURN_STORAGE_KEY, from.pathname + from.search);
      } catch {
        // Session storage unavailable: the back button falls back to the map
      }
    }
  });

  function goBack() {
    let target: string | null = null;
    try {
      target = sessionStorage.getItem(RETURN_STORAGE_KEY);
    } catch {
      // Session storage unavailable: fall back to the map
    }
    void goto(target ?? resolve("world"));
  }
</script>

<svelte:head>
  <title>{pageTitle("Explore search results")}</title>
  <meta name="description" content="Overview of the current search results." />
</svelte:head>

<div class="flex w-full flex-col gap-4 p-4 text-sm sm:p-8">
  <div class="flex items-center justify-between gap-2">
    <h1 class="text-lg font-medium">Explore search results</h1>
    <div class="flex gap-1">
      <Button variant="outline" onclick={() => (searchDialogOpen = true)}>
        <span class="icon-[lucide--list-filter] size-4" aria-hidden="true"></span>
        Edit search
      </Button>
      <Button variant="ghost" onclick={goBack}>
        <span class="icon-[lucide--arrow-left] shrink-0 size-4"></span>
        Back
      </Button>
    </div>
  </div>

  <SearchDialog bind:open={searchDialogOpen} onShowResults={() => (searchDialogOpen = false)} />

  {#if !searchState.active}
    <div class="flex flex-col items-start gap-3 rounded-md border border-dashed p-4">
      <p class="text-muted-foreground">No search is active. Set a search or filters to explore the climbing data.</p>
      <Button onclick={() => (searchDialogOpen = true)}>
        <span class="icon-[lucide--search] size-4" aria-hidden="true"></span>
        Explore data
      </Button>
    </div>
  {:else if searchState.result === undefined}
    <p class="text-muted-foreground">
      {localDb.ready
        ? "No results"
        : "Searching everywhere needs all the data. Open an area first, or download everything in the sidebar."}
    </p>
  {:else}
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span class="font-semibold">{searchState.result.matches.size} matches</span>
      {#if searchState.result.status === "searching"}
        <span class="text-xs text-muted-foreground">Searching...</span>
      {:else if searchState.result.status === "paused"}
        <span class="text-xs text-muted-foreground">Paused — continue from the sidebar to load more.</span>
      {/if}
    </div>

    {#if searchState.activeFilters.length > 0}
      <div class="flex flex-wrap gap-1.5">
        {#each searchState.activeFilters as filter (filter.id)}
          <Button size="xs" variant="secondary" onclick={filter.clear}>
            {filter.label}
            <span class="icon-[lucide--x] size-3" aria-hidden="true"></span>
          </Button>
        {/each}
      </div>
    {/if}

    {#if loadError}
      <p class="rounded-md border border-destructive/40 p-3 text-destructive">{loadError}</p>
    {/if}

    {#if stats.total > 0}
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        {#each stats.disciplines as discipline (discipline.type)}
          {#each discipline.styles as entry (`${discipline.type}:${entry.style}`)}
            <span class="inline-flex items-center gap-1.5">
              <span class="size-2.5 rounded-xs" style:background-color={STAT_STYLE_COLORS[entry.style]}></span>
              <span class="text-muted-foreground">{STAT_STYLE_LABELS[entry.style]}:</span>
              <span class="font-medium">{entry.total}</span>
            </span>
          {/each}
        {/each}
        {#if stats.ungraded > 0}
          <span class="text-muted-foreground">{stats.ungraded} ungraded</span>
        {/if}
        {#if stats.gyms > 0}
          <Button
            size="xs"
            variant={sectorChartFilter.selection?.gyms ? "default" : "outline"}
            onclick={() => selectChart("route", displayScale("route"), undefined, undefined, undefined, true)}
          >
            {stats.gyms} gyms
          </Button>
        {/if}
      </div>

      <div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {#each stats.disciplines as discipline (discipline.type)}
          {@const scale = displayScale(discipline.type)}
          <section class="min-w-0 rounded-md border p-3.5">
            <GradeHistogram
              stats={discipline}
              {scale}
              label={discipline.type === "viaFerrata"
                ? "Via ferrata"
                : discipline.type.charAt(0).toUpperCase() + discipline.type.slice(1)}
              selectedBin={sectorChartFilter.selection?.gradeType === discipline.type
                ? sectorChartFilter.selection.bin?.id
                : undefined}
              selectedStyle={sectorChartFilter.selection?.gradeType === discipline.type
                ? sectorChartFilter.selection.style
                : undefined}
              onselect={(bin, style) => selectChart(discipline.type, scale, bin, style)}
              onselectall={() => selectChart(discipline.type, scale)}
              onselectstyle={(style) => selectChart(discipline.type, scale, undefined, style)}
              onselectungraded={() => selectChart(discipline.type, scale, undefined, undefined, true)}
              onempty={() => {}}
            />
          </section>
        {/each}
      </div>

      {#if points.length > 0}
        <section class="rounded-md border p-3.5">
          <h2 class="mb-2 text-sm font-semibold">Result heatmap</h2>
          {#await import("#lib/components/geo-heatmap.svelte")}
            <Loader class="h-72" />
          {:then { default: GeoHeatmap }}
            <GeoHeatmap {points} label="Search result heatmap" />
          {/await}
        </section>
      {/if}

    {:else}
      <p class="text-muted-foreground">No climbing elements among the matches.</p>
    {/if}

    {#if routeRows.length > 0}
      <div class="flex flex-col gap-1">
        <p class="text-xs font-medium text-muted-foreground">{routeRows.length} routes in the results</p>
        <div
          class="overflow-y-auto rounded-md border"
          style:height="{LIST_VIEWPORT}px"
          onscroll={(e) => (scrollTop = (e.currentTarget as HTMLElement).scrollTop)}
        >
          <div style:height="{routeRows.length * ROW_HEIGHT}px" style:position="relative">
            <div style:position="absolute" style:top="{firstVisible * ROW_HEIGHT}px" class="flex w-full flex-col">
              {#each routeRows.slice(firstVisible, firstVisible + visibleCount) as row (row.slug)}
                <a
                  href={row.url}
                  class="flex items-center justify-between gap-2 border-b px-3 text-sm hover:bg-muted"
                  style:height="{ROW_HEIGHT}px"
                >
                  <span class="truncate">{row.name}</span>
                  <span class="shrink-0 text-xs text-muted-foreground">{row.grade ?? ""}</span>
                </a>
              {/each}
            </div>
          </div>
        </div>
      </div>
    {/if}
  {/if}
</div>
