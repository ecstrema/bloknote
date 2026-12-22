<script lang="ts">
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import { worldRefHref } from "#lib/helpers/url.js";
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
  import { getCountrySlug } from "#lib/helpers/slug.js";
  import { featureToType } from "#lib/data/parse/data.js";
  import { goto } from "$app/navigation";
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
    matchesLogbookFilter,
    type LogbookFilter,
  } from "./logbook-filter.js";
  import { displayLogbookGrade, inferredLogStyle } from "./logbook-grade.js";
  import type {
    LocalTickEntry,
    LocalStarEntry,
    LocalRatingEntry,
    LocalCommentEntry,
  } from "#lib/data/network/atproto.svelte.js";

  let {
    filter,
    onfilter,
    onlength,
    data,
  }: {
    filter?: LogbookFilter;
    onfilter: (filter: LogbookFilter) => void;
    /** Clicking the climbed distance opens the ticks ordered and editable by length (issue #398) */
    onlength: () => void;
    /** Another climber's public logs (issue #759): replaces the local ticks, stars, ratings and
     * comments, so the same charts and stats show for remote logbooks */
    data?: {
      ticks: LocalTickEntry[];
      stars: LocalStarEntry[];
      ratings: LocalRatingEntry[];
      comments: LocalCommentEntry[];
    };
  } = $props();

  /** The records the panel shows: the provided remote data, or the local account's */
  const view = $derived(
    data ?? {
      ticks: atproto.ticks,
      stars: atproto.stars,
      ratings: atproto.ratings,
      comments: atproto.comments,
    },
  );

  type ResolvedRef = {
    slug: string;
    name?: string;
    grade?: Grade;
    gradeRef?: number;
    style?: string;
    length?: number;
    coordinates?: { lat: number; lon: number };
    /** Resolved feature type and tags, for the shared world-search criteria (issue #777) */
    type?: string;
    tags?: Record<string, string>;
  };

  /** Ticks and stars resolved against the local database: the route's slug, name, and grade */
  let resolvedRefs = $state<Record<string, ResolvedRef>>({});

  /** Ticks pointing at an OSM element: subject-less ticks (routes not on OSM yet) are excluded */
  const osmTicks = $derived(view.ticks.filter((t) => t.subject));

  const osmRefs = $derived([
    ...new Set([...osmTicks, ...view.stars].map((entry) => `${entry.subject!.type}-${entry.subject!.id}`)),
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
              type: featureToType(entry.data),
              tags,
            },
          ];
        }),
      );
    });
  });

  const refKey = (subject: OsmElementRef) => `${subject.type}-${subject.id}`;

  /** Grade of a tick's route in the display scale, resolved against the local database */
  function gradeLookup(subject: OsmElementRef): ClimbingGradeRef | undefined {
    const grade = resolvedRefs[refKey(subject)]?.grade;
    if (!grade || grade.scale === "unknown") return undefined;
    const displayed = displayLogbookGrade(grade);
    if (displayed.scale === "unknown") return undefined;
    return { scale: displayed.scale, value: displayed.v };
  }

  const stats = $derived(computeUserStats(view.ticks, gradeLookup));

  function refHref(subject: OsmElementRef): string {
    return worldRefHref(resolvedRefs[refKey(subject)], refKey(subject));
  }

  const sessionCount = $derived(
    new Set(
      view.ticks
        .map((t) => t.climbedAt)
        .filter((day): day is string => !!day)
        .map((day) => day.slice(0, 10)),
    ).size,
  );
  const routeCount = $derived(new Set(osmTicks.map((t) => refKey(t.subject!))).size);
  /** Subjects carrying a star rating (issue #514) */
  const ratedSubjects = $derived(new Set(view.ratings.map((rating) => refKey(rating.subject))));
  /** Subjects bookmarked or commented in the viewed logbook, for the shared premades (issue #777) */
  const starredSubjects = $derived(new Set(view.stars.map((star) => refKey(star.subject))));
  const commentedSubjects = $derived(new Set(view.comments.map((comment) => refKey(comment.subject))));
  const tickData = $derived(
    view.ticks.map((tick) => {
      const resolved = tick.subject ? resolvedRefs[refKey(tick.subject)] : undefined;
      const parsedGrade = resolved?.grade ?? getGrade({ "climbing:grade": tick.grade } as Tags)?.v;
      const grade = parsedGrade ? displayLogbookGrade(parsedGrade) : undefined;
      return {
        id: tick.localId!,
        tick,
        grade,
        gradeRef: resolved?.gradeRef ?? (grade ? getGradeReference({ "climbing:grade": tick.grade } as Tags) : undefined),
        // Ticks whose route is not resolved (or has no style tags) still land in the difficulty
        // graph their parsed grade implies, like the area charts do (issue #413); route-family
        // grades of unmatched routes assume sport (issue #779)
        routeStyle: resolved?.style ?? (parsedGrade ? inferredLogStyle(parsedGrade.scale) : undefined),
        name: resolved?.name ?? tick.name,
        length: resolved?.length,
        coordinates: resolved?.coordinates,
        rated: tick.subject ? ratedSubjects.has(refKey(tick.subject)) : false,
        type: resolved?.type,
        slug: resolved?.slug,
        tags: resolved?.tags,
        bookmarked: tick.subject ? starredSubjects.has(refKey(tick.subject)) : false,
        commented: tick.subject ? commentedSubjects.has(refKey(tick.subject)) : false,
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
            {
              grade: datum.grade,
              style: datum.routeStyle,
              coordinates: datum.coordinates,
              rated: datum.rated,
              length: datum.length,
              name: datum.name,
              type: datum.type,
              slug: datum.slug,
              tags: datum.tags,
              bookmarked: datum.bookmarked,
              commented: datum.commented,
            },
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

  /** Distinct countries climbed (issue #620): the country region of every resolved route's slug */
  const countryCount = $derived.by(() => {
    const countries = new Set<string>();
    for (const tick of osmTicks) {
      const slug = resolvedRefs[refKey(tick.subject!)]?.slug;
      if (slug) countries.add(getCountrySlug(slug));
    }
    return countries.size;
  });

  /** Climbs not matched to any OSM element (issue #620): the subject-less ticks */
  const unmatchedCount = $derived(view.ticks.filter((t) => !t.subject).length);

  /** Ascended routes without a star rating (issue #514) */
  const unratedCount = $derived.by(() => {
    const unrated = new Set<string>();
    for (const datum of filteredData) {
      if (!datum.tick.subject || datum.tick.outcome === "attempt") continue;
      if (!datum.rated) unrated.add(refKey(datum.tick.subject));
    }
    return unrated.size;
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

  /** Clears the active filter: the calendar selection can be emptied (issue #747) */
  function pickOrClear(next: LogbookFilter | undefined) {
    if (next) pick(next);
    else if (filter) onfilter(filter);
  }

  /** Charts currently expanded (issue #755): an expanded difficulty chart shows its finer grades */
  let expandedCharts = $state<Set<string>>(new Set());
  function setExpanded(key: string, expanded: boolean) {
    const next = new Set(expandedCharts);
    if (expanded) next.add(key);
    else next.delete(key);
    expandedCharts = next;
  }

  /** Displayed grade of every reference value per climbing style, labeling the fine columns (issue #760) */
  const fineLabels = $derived.by(() => {
    const labels = new Map<string, Record<number, string>>();
    for (const datum of filteredData) {
      if (!datum.grade || datum.gradeRef === undefined) continue;
      const style = datum.routeStyle ?? "unknown";
      const entry = labels.get(style) ?? {};
      entry[datum.gradeRef] ??= datum.grade.v;
      labels.set(style, entry);
    }
    return labels;
  });

  /** A difficulty chart shows the individual grades instead of the coarse bins when its style's
   * bin is filtered (the narrow range can then be broken down) or the chart is expanded (issue #760) */
  function isFine(style: string): boolean {
    return expandedCharts.has(style) || (filter?.kind === "bin" && (filter.style ?? "unknown") === style);
  }

  /** Short UTC date of an ISO day, for the streak's range (issue #747) */
  function shortDate(day: string): string {
    return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    });
  }
</script>

{#if data ? view.ticks.length > 0 : (atproto.configured || atproto.ticks.length > 0 || atproto.stars.length > 0 || atproto.comments.length > 0 || atproto.ratings.length > 0)}
  <section class="flex flex-col gap-4 py-6">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 class="font-medium">{data ? "Climbing stats" : "Your climbing stats"}</h2>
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
            {view.stars.length} bookmarked</button
          > · {view.comments.length} comments · {view.ratings.length} ratings
        </p>
      </div>
    </div>

    {#snippet metric(label: string, value: string, detail: string, onclick?: () => void, title?: string, detailOnclick?: () => void, detailTitle?: string)}
      <!-- Clicking the whole card does what it shows (issue #673); the small detail text under does
           the complementary action, and stops the propagation so it does not trigger the card -->
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <div
        class="rounded-md border p-3"
        class:cursor-pointer={!!onclick}
        role={onclick ? "button" : undefined}
        tabindex={onclick ? 0 : undefined}
        title={title}
        onclick={onclick}
        onkeydown={(event) => {
          if (onclick && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            onclick();
          }
        }}
      >
        <p class="text-xs text-muted-foreground">{label}</p>
        <p class="mt-1 text-xl font-semibold">{value}</p>
        {#if detailOnclick}
          <button
            type="button"
            class="text-[11px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
            title={detailTitle}
            onclick={(event) => {
              event.stopPropagation();
              detailOnclick();
            }}
          >
            {detail}
          </button>
        {:else}
          <p class="text-[11px] text-muted-foreground">{detail}</p>
        {/if}
      </div>
    {/snippet}

    <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {@render metric(
        "Distance climbed",
        `${(distance.meters / 1000).toFixed(distance.meters >= 10_000 ? 0 : 1)} km`,
        `${distance.missingRoutes} routes without a length`,
        // Clicking the card filters the climbs with a length and orders the list by length
        // (issue #673); the detail text filters the climbs without a length instead
        () => {
          onlength();
          pick({ kind: "length", value: "1" });
        },
        "Filter the climbs with a length and order the list by length",
        () => pick({ kind: "length", value: "0" }),
        "Filter the list for climbs without a length",
      )}
      {@render metric(
        "Stars",
        String(atproto.ratings.length),
        `${unratedCount} climbs without a rating`,
        // The total stars climbed, with the card filtering the rated climbs and the detail text
        // the unrated ones (issue #673)
        () => pick({ kind: "rated", value: "1" }),
        "Filter the list for climbs with a star rating",
        () => pick({ kind: "unrated", value: "1" }),
        "Filter the list for climbs without a star rating",
      )}
      {@render metric(
        "Longest streak",
        `${streak.days} days`,
        // The date range instead of a generic caption (issue #747)
        streak.start && streak.end
          ? streak.start === streak.end
            ? shortDate(streak.start)
            : `${shortDate(streak.start)} → ${shortDate(streak.end)}`
          : "No consecutive climbing days",
        // Clicking filters by the streak's days (issue #620): the whole range, and the activity
        // chart highlights the selected range
        streak.days > 1 && streak.start && streak.end
          ? () => pick({ kind: "range", value: `${streak.start}/${streak.end}` })
          : undefined,
        "Filter the list by the streak's days",
      )}
      {@render metric(
        "Countries climbed",
        String(countryCount),
        unmatchedCount > 0 ? `${unmatchedCount} climbs not on the map` : "From the mapped climbs",
        undefined,
        undefined,
        unmatchedCount > 0 ? () => pick({ kind: "unmatched", value: "1" }) : undefined,
        "Filter the list for climbs not on the map",
      )}
    </div>

    <div class="grid min-w-0 gap-3 lg:grid-cols-2">
      {#each difficultyGroups as group (group.style)}
        {@const scale = displayScale(disciplineForStyle(group.style))}
        <LogbookChartCard
          title="{styleLabel(group.style)} difficulty"
          onexpand={(expanded) => setExpanded(group.style, expanded)}
        >
          {#snippet children(h)}
            <GradeHistogram
              stats={group.stats}
              {scale}
              label={styleLabel(group.style)}
              selectedBin={selectedBinFor(group.style, scale)}
              selectedStyle={filter?.kind === "bin" && (filter.style ?? "unknown") === group.style
                ? group.style
                : undefined}
              fine={isFine(group.style)}
              gradeLabels={fineLabels.get(group.style)}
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
            <LogbookSendScatter {points} chartHeight={h} onclick={(point) => pick({ kind: "days", value: point.date })} />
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
        <LogbookChartCard title="Activity" expandable={false}>
          {#snippet children(h)}
            <LogbookCalendar data={filteredData} {filter} onpick={pickOrClear} />
          {/snippet}
        </LogbookChartCard>
      </div>

      <div class="lg:col-span-2">
        <LogbookChartCard title="Climber type" expandable={false}>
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

    {#if view.stars.length > 0}
      <div id="logbook-bookmarked">
        <h3 class="text-xs font-semibold uppercase text-muted-foreground">Bookmarked climbs</h3>
        <ul class="mt-1.5 flex flex-wrap gap-2 text-sm">
          {#each view.stars as star (star)}
            <li>
              <a
                href={refHref(star.subject)}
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
  </section>
{/if}
