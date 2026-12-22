<script lang="ts">
  import { Chart, Layer, Rect, Text } from "layerchart/svg";
  import { scaleBand } from "d3-scale";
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
    if (pickedYear !== undefined && Number.isInteger(picked) && picked >= 1900 && picked <= 2100) return picked;
    return years[0] ?? new Date().getUTCFullYear();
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

  function opacity(count: number): number {
    return count ? 0.3 + (count / max) * 0.7 : 0.08;
  }

  /**
   * The month separators drawn at once, as a single connected path (issue #747): a vertical line to
   * the left of each month's first column except January (it would separate nothing at the left
   * edge of the grid), and a horizontal line above the month's first day except when that day is a
   * Monday (the vertical line already marks the month there).
   */
  function monthSeparatorPath(context: { xScale: (week: number) => number | undefined; yScale: (weekday: number) => number | undefined }): string {
    const top = context.yScale(0) ?? 0;
    const bottom = (context.yScale(6) ?? 0) + CELL;
    let d = "";
    for (const mark of monthMarks) {
      const x = (context.xScale(mark.week) ?? 0) - GAP / 2;
      if (mark.month !== 1) d += `M${x},${top}V${bottom}`;
      if (mark.weekday !== 0) d += `M${x},${(context.yScale(mark.weekday) ?? 0) - GAP / 2}H${x + CELL + GAP}`;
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
          <Text
            x={(context.xScale(mark.week) ?? 0) + 1}
            y={LABEL_SPACE - 8}
            font-size={9}
            fill="var(--color-muted-foreground)"
          >
            {mark.label}
          </Text>
        {/each}
        {@const separators = monthSeparatorPath(context)}
        {#if separators}
          <path d={separators} class="stroke-border" fill="none" stroke-width={1} />
        {/if}
        {#each days as day (day.key)}
          {@const active = selectedDays.has(day.key)}
          {@const dragged =
            dragStart !== undefined && dragEnd !== undefined && day.key >= dragStart && day.key <= dragEnd}
          {@const inSelection = dragged || active || covers(day.key)}
          <g
            role="button"
            tabindex={day.count > 0 ? 0 : -1}
            aria-label="{dayTitle(day.key)}: {day.count} logs"
            aria-pressed={inSelection}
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
            class={day.count > 0 ? "cursor-pointer outline-none" : "outline-none"}
          >
            <Rect
              x={context.xScale(day.week) ?? 0}
              y={context.yScale(day.weekday) ?? 0}
              width={CELL}
              height={CELL}
              rx={2}
              fill="var(--primary)"
              opacity={inSelection ? 1 : opacity(day.count)}
              stroke={inSelection ? "var(--foreground)" : undefined}
              stroke-width={1}
            />
          </g>
        {/each}
      </Layer>
    {/snippet}
    </Chart>
  {/if}
</div>
<svelte:window onpointerup={commitDrag} onpointercancel={() => (dragAnchor = undefined)} />