<script lang="ts">
  import { resolve } from "$app/paths";
  import { atproto, UndoableListDelete, UndoableListItemRemove, type LocalListEntry } from "#lib/data/network/atproto.svelte.js";
  import { getAppState } from "#lib/data/app-state.js";
  import { computeUserStats, type ClimbingGradeRef, type OsmElementRef } from "@bloknote/common";
  import PendingSyncBadge from "#lib/components/pending-sync-badge.svelte";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import {
    extractRouteStyle,
    getCoordinates,
    getGrade,
    getGradeBins,
    getGradeReference,
    getLength,
    disciplineForStyle,
    styleFromGradeScale,
    STAT_STYLE_COLORS,
    STAT_STYLE_LABELS,
    type GradeBin,
    type StatDisciplineSummary,
    type StatGradeType,
    type StatStyleKey,
  } from "@bloknote/osm-climbing";
  import type { Grade } from "#lib/types.js";
  import type { OsmFeature, Tags } from "osm-api";
  import type { ScaleId } from "@bloknote/holy-grade";
  import type { MapElementFeature } from "#lib/data/db/types.js";
  import { gradingScales } from "#lib/data/grading-scales.svelte.js";
  import { goto } from "$app/navigation";
  import { Button } from "#components/ui/button/index.js";
  import { showToast } from "#components/toasts.svelte.js";
  import LogbookChartCard from "./logbook-chart-card.svelte";
  import LogbookBarChart from "./logbook-bar-chart.svelte";
  import LogbookSendScatter from "./logbook-send-scatter.svelte";
  import LogbookCalendar from "./logbook-calendar.svelte";
  import LogbookStyleBar from "./logbook-style-bar.svelte";
  import GradeHistogram from "#components/charts/grade-histogram.svelte";
  import {
    ascentColor,
    ascentCounts,
    distanceStats,
    heatPoints,
    longestStreak,
    sendPoints,
    styleCounts,
    weekdayCounts,
    type LogbookTickDatum,
    type SendPoint,
  } from "./logbook-stats.js";
  import {
    logbookFilterLabel,
    matchesLogbookFilter,
    type LogbookFilter,
  } from "./logbook-filter.js";
  import { displayLogbookGrade } from "./logbook-grade.js";

  let {
    filter,
    onfilter,
    onlength,
  }: {
    filter?: LogbookFilter;
    onfilter: (filter: LogbookFilter) => void;
    /** Clicking the climbed distance opens the ticks ordered and editable by length (issue #398) */
    onlength: () => void;
  } = $props();

  const appState = getAppState();

  /** Deletes a list with an undo toast and ctrl+z support (issue #489) */
  function deleteListWithUndo(list: LocalListEntry) {
    appState.undoStack.do(new UndoableListDelete(list));
    showToast("List deleted", {
      detail: `${list.name} can be restored.`,
      timeout: 6000,
      actions: [{ label: "Restore", onclick: () => appState.undoStack.undo() }],
    });
  }

  /** Removes a climb from a list with an undo toast and ctrl+z support (issue #573) */
  function removeListItemWithUndo(list: LocalListEntry, item: LocalListEntry["items"][number]) {
    appState.undoStack.do(new UndoableListItemRemove(list, item));
    showToast("Removed from the list", {
      detail: `${resolvedRefs[`${item.type}-${item.id}`]?.name ?? `${item.type}/${item.id}`} can be restored.`,
      timeout: 6000,
      actions: [{ label: "Restore", onclick: () => appState.undoStack.undo() }],
    });
  }

  type ResolvedRef = {
    slug: string;
    name?: string;
    grade?: Grade;
    gradeRef?: number;
    style?: string;
    length?: number;
    coordinates?: { lat: number; lon: number };
  };

  /** Ticks and stars resolved against the local database: the route's slug, name, and grade */
  let resolvedRefs = $state<Record<string, ResolvedRef>>({});

  /** Ticks pointing at an OSM element: subject-less ticks (routes not on OSM yet) are excluded */
  const osmTicks = $derived(atproto.ticks.filter((t) => t.subject));

  const osmRefs = $derived([
    ...new Set([
      ...[...osmTicks, ...atproto.stars].map((entry) => `${entry.subject!.type}-${entry.subject!.id}`),
      ...atproto.lists.flatMap((list) => list.items.map((item) => `${item.type}-${item.id}`)),
    ]),
  ]);

  $effect(() => {
    const refs = osmRefs;
    if (!localDb.ready || refs.length === 0) return;
    void localDb.getByOsmRefs(refs).then((entries) => {
      resolvedRefs = Object.fromEntries(
        Object.entries(entries).map(([ref, entry]) => {
          const tags = "tags" in entry.data ? (entry.data.tags ?? {}) : {};
          return [
            ref,
            {
              slug: entry.slug,
              name: tags.name,
              grade: getGrade(tags)?.v,
              gradeRef: getGradeReference(tags),
              style: extractRouteStyle(tags),
              length: getLength(tags),
              coordinates: getCoordinates(entry.data as OsmFeature),
            },
          ];
        }),
      );
    });
  });

  const refKey = (subject: OsmElementRef) => `${subject.type}-${subject.id}`;

  /** Inline rename of a bookmark list (issue #382): the uri of the list being renamed */
  let editingListUri = $state<string>();
  let editName = $state("");

  function commitRename(list: (typeof atproto.lists)[number]) {
    const name = editName.trim();
    if (editingListUri !== list.uri) return;
    editingListUri = undefined;
    if (name && name !== list.name) void atproto.updateList(list, { name });
  }

  /** Grade of a tick's route in the display scale, resolved against the local database */
  function gradeLookup(subject: OsmElementRef): ClimbingGradeRef | undefined {
    const grade = resolvedRefs[refKey(subject)]?.grade;
    if (!grade || grade.scale === "unknown") return undefined;
    const displayed = displayLogbookGrade(grade);
    if (displayed.scale === "unknown") return undefined;
    return { scale: displayed.scale, value: displayed.v };
  }

  const stats = $derived(computeUserStats(atproto.ticks, gradeLookup));

  function refHref(type: string, id: number): string {
    const resolved = resolvedRefs[`${type}-${id}`];
    return resolved
      ? resolve("/world/[...slug]", { slug: resolved.slug })
      : `${resolve("/world/[...slug]", { slug: "" })}?id=${type}-${id}`;
  }

  const sessionCount = $derived(
    new Set(
      atproto.ticks
        .map((t) => t.climbedAt)
        .filter((day): day is string => !!day)
        .map((day) => day.slice(0, 10)),
    ).size,
  );
  const routeCount = $derived(new Set(osmTicks.map((t) => refKey(t.subject!))).size);
  /** Subjects carrying a star rating (issue #514) */
  const ratedSubjects = $derived(new Set(atproto.ratings.map((rating) => refKey(rating.subject))));
  const tickData = $derived(
    atproto.ticks.map((tick) => {
      const resolved = tick.subject ? resolvedRefs[refKey(tick.subject)] : undefined;
      const parsedGrade = resolved?.grade ?? getGrade({ "climbing:grade": tick.grade } as Tags)?.v;
      const grade = parsedGrade ? displayLogbookGrade(parsedGrade) : undefined;
      return {
        id: tick.localId!,
        tick,
        grade,
        gradeRef: resolved?.gradeRef ?? (grade ? getGradeReference({ "climbing:grade": tick.grade } as Tags) : undefined),
        // Ticks whose route is not resolved (or has no style tags) still land in the difficulty
        // graph their parsed grade implies, like the area charts do (issue #413)
        routeStyle: resolved?.style ?? (parsedGrade ? styleFromGradeScale(parsedGrade.scale) : undefined),
        name: resolved?.name ?? tick.name,
        length: resolved?.length,
        coordinates: resolved?.coordinates,
        rated: tick.subject ? ratedSubjects.has(refKey(tick.subject)) : false,
      } satisfies LogbookTickDatum;
    }),
  );
  /**
   * The active filter applies to the whole visualization (issue #406): the charts, the metrics
   * and the heatmap all show only the filtered logs, not just the list below.
   */
  const filteredData = $derived(
    filter
      ? tickData.filter((datum) =>
          matchesLogbookFilter(
            datum.tick,
            { grade: datum.grade, style: datum.routeStyle, coordinates: datum.coordinates, rated: datum.rated },
            filter,
          ),
        )
      : tickData,
  );
  const ascents = $derived(ascentCounts(filteredData));
  const weekdays = $derived(weekdayCounts(filteredData));
  const styles = $derived(styleCounts(filteredData));
  const distance = $derived(distanceStats(filteredData));
  const streak = $derived(longestStreak(filteredData));
  const mappedTicks = $derived(heatPoints(filteredData).length);

  /** Ascended routes with and without a star rating (issue #514) */
  const ratingStats = $derived.by(() => {
    const rated = new Set<string>();
    const unrated = new Set<string>();
    for (const datum of filteredData) {
      if (!datum.tick.subject || datum.tick.outcome === "attempt") continue;
      (datum.rated ? rated : unrated).add(refKey(datum.tick.subject));
    }
    return { rated: rated.size, unrated: unrated.size };
  });

  function scrollTo(id: string) {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /** One sends-over-time scatter per climbing style, dots colored by ascent type (issue #454) */
  const sendGroups = $derived.by(() => {
    const groups = new Map<string, SendPoint[]>();
    for (const point of sendPoints(filteredData)) {
      const list = groups.get(point.style);
      if (list) list.push(point);
      else groups.set(point.style, [point]);
    }
    return [...groups.entries()];
  });

  /**
   * All mapped routes of the local dataset (issue #407): at high zoom the heatmap shows their
   * individual dots, not only the aggregated heatmap of the climbed routes. Queried straight
   * from SQL, scoped to the area of the climbed points (issue #518): the full feature collection
   * is never pulled just to filter route dots on the main thread.
   */
  let routeDots = $state.raw<MapElementFeature[]>([]);
  $effect(() => {
    if (!localDb.ready || mappedTicks === 0) return;
    const points = heatPoints(filteredData);
    if (points.length === 0) {
      routeDots = [];
      return;
    }
    const lats = points.map((point) => point.lat);
    const lons = points.map((point) => point.lon);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);
    // A margin around the climbed area, so the dots stay visible when the heatmap map is panned
    const bbox = {
      minLat: minLat - Math.max((maxLat - minLat) / 2, 1),
      maxLat: maxLat + Math.max((maxLat - minLat) / 2, 1),
      minLon: minLon - Math.max((maxLon - minLon) / 2, 1),
      maxLon: maxLon + Math.max((maxLon - minLon) / 2, 1),
    };
    let cancelled = false;
    void localDb.getRouteDots(bbox).then((collection) => {
      if (cancelled) return;
      routeDots = collection.features;
    });
    return () => {
      cancelled = true;
    };
  });

  function styleLabel(style: string): string {
    if (style === "unknown") return "Other";
    return STAT_STYLE_LABELS[style as keyof typeof STAT_STYLE_LABELS] ?? style;
  }

  function showNotice(label: string) {
    showToast(`No ${label} logs to show.`);
  }

  /** The display scale of a difficulty group, matching how the tick grades are converted */
  function displayScale(type: StatGradeType): ScaleId {
    if (type === "route") return gradingScales.effective("route") as ScaleId;
    if (type === "boulder") return gradingScales.effective("boulder") as ScaleId;
    if (type === "ice") return "WI";
    if (type === "aid") return "Aid";
    return gradingScales.effective("viaFerrata") as ScaleId;
  }

  /**
   * One difficulty histogram per climbing style, reusing the area charts' component (issue #413):
   * ticks whose style is unknown are grouped by the style their parsed grade implies, and only
   * ticks with a known grade reference take part (the area charts' "ungraded" bucket does not
   * apply to the logbook).
   */
  const difficultyGroups = $derived.by(() => {
    const groups = new Map<StatStyleKey, StatDisciplineSummary>();
    for (const datum of filteredData) {
      if (!datum.grade || datum.gradeRef === undefined) continue;
      const style = (datum.routeStyle ?? "unknown") as StatStyleKey;
      const group = groups.get(style) ?? {
        type: disciplineForStyle(style),
        total: 0,
        ungraded: 0,
        styles: [{ style, total: 0, ungraded: 0, grades: {} }],
      };
      group.total++;
      group.styles[0]!.total++;
      group.styles[0]!.grades[datum.gradeRef] = (group.styles[0]!.grades[datum.gradeRef] ?? 0) + 1;
      groups.set(style, group);
    }
    // Stable order: known styles in their label order first, unknown last (the "unknown" key of
    // STAT_STYLE_LABELS is skipped here so it is not pushed twice — issue #408 followup)
    const keys = Object.keys(STAT_STYLE_LABELS).filter((key) => key !== "unknown" && groups.has(key as StatStyleKey));
    if (groups.has("unknown")) keys.push("unknown");
    for (const key of groups.keys()) if (!keys.includes(key)) keys.push(key);
    return keys.map((key) => ({ style: key as StatStyleKey, stats: groups.get(key as StatStyleKey)! }));
  });

  /** The grade bin matching an active "bin" filter of this group, for the chart highlight */
  function selectedBinFor(style: StatStyleKey, scale: ScaleId): string | undefined {
    if (filter?.kind !== "bin" || (filter.style ?? "unknown") !== style) return undefined;
    const [min = 0, max = 0] = filter.value.split("-").map(Number);
    return getGradeBins(scale).find((bin) => bin.min === min && bin.max === max)?.id;
  }

  function selectBin(style: StatStyleKey, bin: GradeBin) {
    pick({ kind: "bin", value: `${bin.min}-${bin.max}`, style, label: bin.label });
  }

  function pick(next: LogbookFilter) {
    onfilter(next);
  }
</script>

{#if atproto.configured || atproto.ticks.length > 0 || atproto.stars.length > 0 || atproto.comments.length > 0 || atproto.ratings.length > 0}
  <section class="flex flex-col gap-4 border-t py-6">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 class="font-medium">Your climbing stats</h2>
        <p class="mt-1 text-sm text-muted-foreground">
          {stats.totalTicks} logs ({stats.totalSends} sends,
          <button
            type="button"
            class="underline-offset-2 hover:text-foreground hover:underline"
            title="Filter the list for attempts"
            onclick={() => pick({ kind: "outcome", value: "attempt" })}
          >
            {stats.totalAttempts} attempts</button
          >) · {routeCount} routes ·
          <button
            type="button"
            class="underline-offset-2 hover:text-foreground hover:underline"
            title="Show the activity chart"
            onclick={() => scrollTo("logbook-activity")}
          >
            {sessionCount} sessions</button
          > ·
          <button
            type="button"
            class="underline-offset-2 hover:text-foreground hover:underline"
            title="Show the bookmarked climbs"
            onclick={() => scrollTo("logbook-bookmarked")}
          >
            {atproto.stars.length} bookmarked</button
          > · {atproto.comments.length} comments · {atproto.ratings.length} ratings
        </p>
      </div>
      {#if filter}
        <Button size="xs" variant="outline" onclick={() => onfilter(filter)}>
          {logbookFilterLabel(filter)}
          <span class="icon-[lucide--x] size-3" aria-hidden="true"></span>
        </Button>
      {/if}
    </div>

    {#snippet metric(label: string, value: string, detail: string, onclick?: () => void, title?: string)}
      <div class="rounded-md border p-3">
        <p class="text-xs text-muted-foreground">{label}</p>
        {#if onclick}
          <button
            type="button"
            class="mt-1 text-xl font-semibold underline-offset-2 hover:underline"
            title={title ?? "Show the climbs by length"}
            {onclick}
          >
            {value}
          </button>
        {:else}
          <p class="mt-1 text-xl font-semibold">{value}</p>
        {/if}
        <p class="text-[11px] text-muted-foreground">{detail}</p>
      </div>
    {/snippet}

    <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {@render metric("Distance climbed", `${(distance.meters / 1000).toFixed(distance.meters >= 10_000 ? 0 : 1)} km`, `${distance.missingRoutes} routes without a length`, onlength)}
      {@render metric("Rated climbs", String(ratingStats.rated), `${ratingStats.unrated} climbs without a rating`, () => pick({ kind: "unrated", value: "1" }), "Filter the list for climbs without a star rating")}
      {@render metric("Longest streak", `${streak} days`, "Consecutive climbing days")}
      {@render metric("Mapped sends", String(mappedTicks), "Unique climbed locations")}
    </div>

    <div class="grid min-w-0 gap-3 lg:grid-cols-2">
      {#each difficultyGroups as group (group.style)}
        {@const scale = displayScale(disciplineForStyle(group.style))}
        <LogbookChartCard title="{styleLabel(group.style)} difficulty">
          {#snippet children(h)}
            <GradeHistogram
              stats={group.stats}
              {scale}
              label={styleLabel(group.style)}
              selectedBin={selectedBinFor(group.style, scale)}
              selectedStyle={filter?.kind === "bin" && (filter.style ?? "unknown") === group.style
                ? group.style
                : undefined}
              onselectall={() => pick({ kind: "style", value: group.style })}
              onselectstyle={() => pick({ kind: "style", value: group.style })}
              onselectungraded={() => {}}
              onselect={(bin: GradeBin) => selectBin(group.style, bin)}
              onempty={showNotice}
              chartHeight={h}
            />
          {/snippet}
        </LogbookChartCard>
      {/each}
      {#each sendGroups as [style, points] (style)}
        <LogbookChartCard title="{styleLabel(style)} sends over time">
          {#snippet children(h)}
            <LogbookSendScatter {points} chartHeight={h} onclick={(point) => pick({ kind: "day", value: point.date })} />
          {/snippet}
        </LogbookChartCard>
      {/each}

      <LogbookChartCard title="Sends by weekday">
        {#snippet children(h)}
          <LogbookBarChart
            data={weekdays}
            label="Logs by weekday"
            selected={filter?.kind === "weekday" ? filter.value : undefined}
            chartHeight={h}
            onclick={(datum) => pick({ kind: "weekday", value: datum.key })}
          />
        {/snippet}
      </LogbookChartCard>
      <LogbookChartCard title="Log types">
        {#snippet children(h)}
          <LogbookBarChart
            data={ascents}
            label="Logs by ascent style"
            selected={filter?.kind === "ascent" ? filter.value : undefined}
            color={(datum) => ascentColor(datum.key)}
            chartHeight={h}
            onclick={(datum) => pick({ kind: "ascent", value: datum.key })}
          />
        {/snippet}
      </LogbookChartCard>

      <div class="lg:col-span-2" id="logbook-activity">
        <LogbookChartCard title="Activity">
          {#snippet children(h)}
            <LogbookCalendar
              data={filteredData}
              selected={filter?.kind === "day" ? filter.value : undefined}
              selectedRange={filter?.kind === "range" ? filter.value : undefined}
              onclick={(day) => pick({ kind: "day", value: day })}
              onrange={(start, end) => pick({ kind: "range", value: `${start}/${end}` })}
            />
          {/snippet}
        </LogbookChartCard>
      </div>

      <div class="lg:col-span-2">
        <LogbookChartCard title="Climber type">
          {#snippet children(h)}
            <LogbookStyleBar
              data={styles}
              selected={filter?.kind === "style" ? filter.value : undefined}
              onclick={(datum) => pick({ kind: "style", value: datum.key })}
              chartHeight={h}
            />
          {/snippet}
        </LogbookChartCard>
      </div>

      {#if mappedTicks > 0}
        <div class="lg:col-span-2">
          <!-- Only the map grows vertically (issue #565): it spans 2 columns and is resized
               with the bottom handle, while the charts keep their natural height -->
          <LogbookChartCard title="Climbing heatmap" resizable>
            {#snippet children(h)}
              {#await import("#lib/components/geo-heatmap.svelte")}
                <div class="h-72 rounded-md bg-muted/40" style:height={h ? `${h}px` : undefined}></div>
              {:then { default: GeoHeatmap }}
                <GeoHeatmap
                  points={heatPoints(filteredData)}
                  routes={routeDots}
                  area={filter?.kind === "area" ? filter.value : undefined}
                  label="Map heatmap of climbing logs"
                  height={h}
                  onopen={(href) => void goto(href)}
                  onselect={(bbox) => {
                    // Shift+drag lasso (issue #406): select the logs inside the rectangle;
                    // a shift+click clears the selection
                    if (bbox) pick({ kind: "area", value: `${bbox.minLon},${bbox.minLat},${bbox.maxLon},${bbox.maxLat}` });
                    else if (filter?.kind === "area") pick(filter);
                  }}
                />
              {/await}
            {/snippet}
          </LogbookChartCard>
        </div>
      {/if}
    </div>

    {#if atproto.stars.length > 0}
      <div id="logbook-bookmarked">
        <h3 class="text-xs font-semibold uppercase text-muted-foreground">Bookmarked climbs</h3>
        <ul class="mt-1.5 flex flex-wrap gap-2 text-sm">
          {#each atproto.stars as star (star)}
            <li>
              <a
                href={refHref(star.subject.type, star.subject.id)}
                class="inline-flex rounded border px-2 py-0.5 text-xs hover:bg-muted"
              >
                {resolvedRefs[`${star.subject.type}-${star.subject.id}`]?.name ??
                  star.label ??
                  `${star.subject.type}/${star.subject.id}`}
              </a>
              {#if !star.uri}
                <PendingSyncBadge />
              {/if}
            </li>
          {/each}
        </ul>
      </div>
    {/if}

    {#if atproto.lists.length > 0}
      <div>
        <h3 class="text-xs font-semibold uppercase text-muted-foreground">Bookmark lists</h3>
        <div class="mt-1.5 grid gap-3 sm:grid-cols-2">
          {#each atproto.lists as list (list.uri ?? list.createdAt ?? list.name)}
            <div class="rounded-md border p-2.5">
              <div class="flex items-center justify-between gap-2">
                {#if editingListUri === list.uri}
                  <input
                    bind:value={editName}
                    class="w-full rounded border bg-transparent px-1 py-0.5 text-sm outline-hidden focus:border-primary"
                    onkeydown={(e) => {
                      if (e.key === "Enter") commitRename(list);
                      else if (e.key === "Escape") editingListUri = undefined;
                    }}
                    onblur={() => commitRename(list)}
                  />
                {:else}
                  <button
                    class="truncate text-sm font-medium hover:underline"
                    title="Rename list"
                    onclick={() => {
                      editingListUri = list.uri;
                      editName = list.name;
                    }}
                  >
                    {list.name}
                  </button>
                {/if}
                <Button
                  size="icon-xs"
                  variant="ghost"
                  title="Delete list"
                  aria-label="Delete list"
                  onclick={() => deleteListWithUndo(list)}
                >
                  <span class="icon-[lucide--trash-2] size-3.5"></span>
                </Button>
              </div>
              {#if list.description}
                <p class="mt-0.5 text-xs text-muted-foreground">{list.description}</p>
              {/if}
              {#if list.items.length > 0}
                <ul class="mt-1.5 flex flex-wrap gap-2 text-sm">
                  {#each list.items as item (item.type + "-" + item.id)}
                    <li class="inline-flex items-center gap-0.5 rounded border pe-1">
                      <a
                        href={refHref(item.type, item.id)}
                        class="rounded px-2 py-0.5 text-xs hover:bg-muted"
                      >
                        {resolvedRefs[`${item.type}-${item.id}`]?.name ?? `${item.type}/${item.id}`}
                      </a>
                      <button
                        type="button"
                        class="rounded p-0.5 text-muted-foreground hover:text-destructive"
                        title="Remove from the list"
                        aria-label="Remove {resolvedRefs[`${item.type}-${item.id}`]?.name ?? `${item.type}/${item.id}`} from the list"
                        onclick={() => removeListItemWithUndo(list, item)}
                      >
                        <span class="icon-[lucide--x] size-3"></span>
                      </button>
                    </li>
                  {/each}
                </ul>
              {:else}
                <p class="mt-1 text-xs text-muted-foreground">
                  Empty list. Add climbs with the list button next to the bookmark.
                </p>
              {/if}
            </div>
          {/each}
        </div>
      </div>
    {/if}
  </section>
{/if}
