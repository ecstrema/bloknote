<script lang="ts">
  import { Chart, Layer } from "layerchart/svg";
  import { scaleBand, scaleLinear } from "d3-scale";
  import type { LogbookTickDatum } from "./logbook-stats.js";
  import { calendarDays, calendarMonthMarks, calendarYears } from "./logbook-stats.js";
  import { hideChartTooltip, showChartTooltip } from "#components/charts/chart-tooltip-shared.svelte.js";
  import { Input } from "#components/ui/input/index.js";
  import type { LogbookFilter } from "./logbook-filter.js";

  /**
   * The activity chart (issue #747): one year of climbing days as a grid of squares. Clicking a day
   * selects it, ctrl+click adds days to the selection, shift+click and click+drag select a date
   * range. The selection is the logbook filter itself, so it also drives the list below.
   */
  let {
    data,
    filter,
    onpick,
  }: {
    data: LogbookTickDatum[];
    filter?: LogbookFilter;
    onpick: (filter: LogbookFilter | undefined) => void;
  } = $props();

  // -------------------------------------------------------------------------------------------
  // One year at a time (issue #674): a number input picks the calendar year to show, defaulting
  // to the latest year with logs, so the cells keep a fixed readable size.
  // -------------------------------------------------------------------------------------------
  const CELL = 13;
  const GAP = 3;
  const STEP = CELL + GAP;
  /** Space above the grid for the month separator labels */
  const LABEL_SPACE = 26;

  const years = $derived(calendarYears(data));
  /** The picked year, falling back to the latest one with logs (the current year always exists) */
  let pickedYear = $state<string>();
  const year = $derived.by(() => {
    const picked = Number(pickedYear);
    if (pickedYear !== undefined && pickedYear !== null && Number.isInteger(picked) && picked >= 1900 && picked <= 2100) return picked;
    return years[0] ?? new Date().getUTCFullYear();
  });

  /** The input shows the year actually displayed: it starts at the latest year with logs, and is
   * left alone once the user edits it (issue #753) */
  let touchedYear = false;
  $effect(() => {
    if (!touchedYear && pickedYear === undefined && years.length > 0) pickedYear = String(years[0]);
  });

  // The grid is aligned on whole weeks (Mondays): the days of the previous year it starts with are
  // skipped (issue #747), their cells would be empty anyway. The week index still counts them, so
  // the columns stay aligned with the weekdays.
  const days = $derived(calendarDays(data, year).filter((day) => day.key.startsWith(`${year}-`)));
  const max = $derived(Math.max(1, ...days.map((day) => day.count)));
  const weeks = $derived([...new Set(days.map((day) => day.week))]);
  const chartWidth = $derived(weeks.length * STEP);
  const chartHeight = $derived(LABEL_SPACE + 7 * STEP);

  /** The month separators: the week and weekday holding each month's first day, with its name on top */
  const monthMarks = $derived(calendarMonthMarks(days, year));

  /** Column span of every month, to center its name above its days (issue #753) */
  const monthSpans = $derived.by(() => {
    const spans = new Map<number, { first: number; last: number }>();
    for (const day of days) {
      const month = Number(day.key.slice(5, 7));
      const span = spans.get(month);
      if (span) span.last = day.week;
      else spans.set(month, { first: day.week, last: day.week });
    }
    return spans;
  });

  /** Route names shown in the hover tooltip, capped to keep the tooltip readable (issue #569) */
  const TOOLTIP_NAMES = 8;

  /** Plain-English day for the tooltip title (issue #747) */
  function dayTitle(key: string): string {
    return new Date(`${key}T00:00:00Z`).toLocaleDateString(undefined, {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    });
  }

  function showDayTooltip(day: (typeof days)[number], event: PointerEvent) {
    const title = dayTitle(day.key);
    if (day.count === 0) {
      showChartTooltip(event, title, ["No routes that day"]);
      return;
    }
    const names = day.names.slice(0, TOOLTIP_NAMES);
    const more = day.names.length - names.length;
    showChartTooltip(event, title, [
      `${day.count} ${day.count === 1 ? "log" : "logs"}`,
      ...names,
      ...(more > 0 ? [`…and ${more} more`] : []),
    ]);
  }

  // -------------------------------------------------------------------------------------------
  // Selection (issue #747): the days and the range of the active filter are highlighted. Plain
  // click selects one day, ctrl+click toggles days in the selection, shift+click and drag select
  // a range.
  // -------------------------------------------------------------------------------------------
  const selectedDays = $derived.by(() => {
    if (filter?.kind === "days") return new Set(filter.value.split(","));
    if (filter?.kind === "day") return new Set([filter.value]);
    return new Set<string>();
  });
  const [rangeStart, rangeEnd] = $derived((filter?.kind === "range" ? filter.value : "").split("/") as string[]);

  function covers(key: string): boolean {
    if (!rangeStart || !rangeEnd) return false;
    return key >= rangeStart && key <= rangeEnd;
  }

  /** The last day picked with a plain or ctrl click: the anchor of the next shift+click range */
  let lastPicked = $state<string>();

  function setDays(picked: string[]) {
    onpick(picked.length === 0 ? undefined : { kind: "days", value: [...new Set(picked)].sort().join(",") });
  }

  function pickSingleDay(day: string) {
    if (selectedDays.size === 1 && selectedDays.has(day) && filter?.kind !== "range") onpick(undefined);
    else setDays([day]);
    lastPicked = day;
  }

  function toggleDay(day: string) {
    const current =
      filter?.kind === "days"
        ? filter.value.split(",")
        : filter?.kind === "day"
          ? [filter.value]
          : [...selectedDays];
    setDays(current.includes(day) ? current.filter((d) => d !== day) : [...current, day]);
    lastPicked = day;
  }

  function pickRange(start: string, end: string) {
    if (start === end) {
      pickSingleDay(start);
      return;
    }
    onpick({ kind: "range", value: `${start}/${end}` });
    lastPicked = undefined;
  }

  // Drag range selection: pointerdown anchors the range, moving over other days extends it,
  // releasing commits it. A drag that stays on one day is a plain day click.
  let dragAnchor = $state<string>();
  let dragEdge = $state<string>();

  function pointerDown(day: (typeof days)[number], event: PointerEvent) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey) return;
    dragAnchor = day.key;
    dragEdge = day.key;
  }

  function pointerEnter(day: (typeof days)[number], event: PointerEvent) {
    showDayTooltip(day, event);
    if (!dragAnchor) return;
    dragEdge = day.key;
  }

  const dragStart = $derived(
    dragAnchor && dragEdge ? (dragAnchor < dragEdge ? dragAnchor : dragEdge) : undefined,
  );
  const dragEnd = $derived(
    dragAnchor && dragEdge ? (dragAnchor < dragEdge ? dragEdge : dragAnchor) : undefined,
  );

  function commitDrag(event: PointerEvent) {
    if (!dragAnchor || !dragEdge) return;
    const anchor = dragAnchor;
    const [start, end] = dragAnchor < dragEdge ? [dragAnchor, dragEdge] : [dragEdge, dragAnchor];
    dragAnchor = undefined;
    dragEdge = undefined;
    if (event.shiftKey && start === end && lastPicked && lastPicked !== anchor) {
      pickRange(lastPicked < anchor ? lastPicked : anchor, lastPicked < anchor ? anchor : lastPicked);
    } else if (start === end) {
      pickSingleDay(start);
    } else {
      pickRange(start, end);
    }
  }

  /** Green of the logo (issue #753): the cells interpolate from a pale green to it, by share of
   * the busiest day */
  const LOGO_GREEN = "#008000";
  const PALE_GREEN = "#d6efd6";
  const countColor = $derived(
    scaleLinear<string>().domain([0, 1]).range([PALE_GREEN, LOGO_GREEN]).clamp(true),
  );

  function color(count: number): string {
    return count ? countColor(count / max) : "var(--muted)";
  }

  /**
   * The month separators drawn at once (issue #747, reshaped in #753): each month's first column
   * except January gets a staircase around the month start — the vertical line is in two parts,
   * running along the previous month's stub days on their right down to a horizontal step spanning
   * the column, then along the month's first days on their left to the grid bottom. When the month
   * starts on a Monday, it reduces to a single full-height vertical line.
   */
  function monthSeparatorPath(context: { xScale: (week: number) => number | undefined; yScale: (weekday: number) => number | undefined }): string {
    const top = context.yScale(0) ?? 0;
    const bottom = (context.yScale(6) ?? 0) + CELL;
    let d = "";
    for (const mark of monthMarks) {
      if (mark.month === 1) continue;
      const left = (context.xScale(mark.week) ?? 0) - GAP / 2;
      const right = (context.xScale(mark.week) ?? 0) + CELL + GAP / 2;
      if (mark.weekday === 0) {
        d += `M${left},${top}V${bottom}`;
        continue;
      }
      // The month starts mid-column: the vertical jogs around its first day, along a single
      // horizontal step centered in the week gap (issue #753)
      const step = (context.yScale(mark.weekday) ?? 0) - GAP / 2;
      d += `M${right},${top}V${step}`;
      d += `M${left},${step}H${right}`;
      d += `M${left},${step}V${bottom}`;
    }
    return d;
  }
</script>

<div class="flex items-center justify-between gap-2">
  <p class="min-h-4 text-[11px] text-muted-foreground">
    Click to select a day, ctrl+click to add days, shift+click or drag to select a range.
  </p>
  <Input
    type="number"
    class="h-7 w-20 shrink-0 text-xs"
    aria-label="Activity year"
    bind:value={pickedYear}
    oninput={() => (touchedYear = true)}
    min={1900}
    max={new Date().getUTCFullYear()}
  />
</div>
<div class="w-full overflow-x-auto pb-1">
  {#if days.length > 0}
    <Chart
      data={days}
      x="week"
      y="weekday"
      xDomain={weeks}
      yDomain={[0, 1, 2, 3, 4, 5, 6]}
      xScale={scaleBand()}
      yScale={scaleBand()}
      width={chartWidth}
      height={chartHeight}
      padding={{ top: LABEL_SPACE, right: 0, bottom: 0, left: 0 }}
    >
    {#snippet children({ context })}
      <Layer role="img" aria-label="Climbing activity in {year}">
        {#each monthMarks as mark (mark.month)}
          {@const span = monthSpans.get(mark.month)}
          <!-- The children are drawn relative to the padded grid origin (issue #753): -8 puts the
               baseline 8px above the top row of cells -->
          <text
            x={span
              ? ((context.xScale(span.first) ?? 0) + (context.xScale(span.last) ?? 0) + CELL) / 2
              : (context.xScale(mark.week) ?? 0) + 1}
            y={-8}
            text-anchor="middle"
            class="fill-muted-foreground text-[9px]"
          >
            {mark.label}
          </text>
        {/each}
        {@const separators = monthSeparatorPath(context)}
        {#if separators}
          <path d={separators} class="stroke-muted-foreground/50" fill="none" stroke-width={1} />
        {/if}
        {#each days as day (day.key)}
          {@const active = selectedDays.has(day.key)}
          {@const dragged =
            dragStart !== undefined && dragEnd !== undefined && day.key >= dragStart && day.key <= dragEnd}
          {@const inSelection = dragged || active || covers(day.key)}
          <!-- A plain rect per day: no wrapping group, one node per day (issue #753) -->
          <rect
            role="button"
            tabindex={day.count > 0 ? 0 : -1}
            aria-label="{dayTitle(day.key)}: {day.count} logs"
            aria-pressed={inSelection}
            x={context.xScale(day.week) ?? 0}
            y={context.yScale(day.weekday) ?? 0}
            width={CELL}
            height={CELL}
            rx={2}
            fill={inSelection ? LOGO_GREEN : color(day.count)}
            stroke={inSelection ? "var(--foreground)" : undefined}
            stroke-width={1}
            class={day.count > 0 ? "cursor-pointer outline-none" : "outline-none"}
            onpointerdown={(event) => pointerDown(day, event)}
            onpointerenter={(event) => pointerEnter(day, event)}
            onpointermove={(event) => showDayTooltip(day, event)}
            onpointerleave={hideChartTooltip}
            onclick={(event) => {
              // Ctrl+click adds the day to the selection (issue #747); plain clicks are handled
              // by the pointerdown/pointerup drag logic above
              if (event.ctrlKey || event.metaKey) {
                event.preventDefault();
                toggleDay(day.key);
              }
            }}
            onkeydown={(event) => {
              if (day.count > 0 && (event.key === "Enter" || event.key === " ")) {
                event.preventDefault();
                pickSingleDay(day.key);
              }
            }}
          />
        {/each}
      </Layer>
    {/snippet}
    </Chart>
  {/if}
</div>
<svelte:window onpointerup={commitDrag} onpointercancel={() => (dragAnchor = undefined)} />