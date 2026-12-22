<script lang="ts">
  import { Axis, Chart, Layer, Point } from "layerchart/svg";
  import { scaleLinear, scaleUtc } from "d3-scale";
  import { Tween } from "svelte/motion";
  import { STAT_STYLE_LABELS } from "@bloknote/osm-climbing";
  import { ascentColor, type SendPoint } from "./logbook-stats.js";
  import { hideChartTooltip, showChartTooltip } from "#components/charts/chart-tooltip-shared.svelte.js";

  let {
    points,
    onclick,
    chartHeight,
  }: {
    points: SendPoint[];
    onclick: (point: SendPoint) => void;
    /** Resizable height in px (issue #508); falls back to the natural size */
    chartHeight?: number;
  } = $props();

  const resolvedHeight = $derived(chartHeight ?? 190);

  const PADDING = { top: 8, right: 12, bottom: 34, left: 34 };
  /** Smallest visible window when zoomed: one week */
  const MIN_SPAN = 7 * 86_400_000;

  let width = $state(0);
  let wrapper = $state<HTMLElement>();

  /** UTC dates for the time axis */
  const data = $derived(points.map((point) => ({ ...point, date: new Date(`${point.date}T12:00:00Z`) })));
  const ascents = $derived([...new Set(data.map((point) => point.ascent))]);
  const fullDomain = $derived(
    data.length > 0 ? ([data[0]!.date, data.at(-1)!.date] as [Date, Date]) : ([new Date(), new Date()] as [Date, Date]),
  );
  const maximum = $derived(Math.max(1, ...data.map((point) => point.reference)));
  /** Reference → displayed grade, for the y axis labels (issue #398) */
  const refLabels = $derived(new Map(data.map((point) => [point.reference, point.grade])));

  // -------------------------------------------------------------------------------------------
  // Zoom & pan of the time axis (issue #485): wheel zooms anchored at the pointer, dragging pans,
  // double-click resets. The window is kept inside the full data range and never below MIN_SPAN.
  // -------------------------------------------------------------------------------------------

  /** The visible window as ms timestamps; undefined shows the whole range */
  let view = $state<[number, number]>();

  // Reset the zoom when the underlying data changes (e.g. the filter changed)
  $effect(() => {
    void data;
    view = undefined;
  });

  const xDomain = $derived(view ? ([new Date(view[0]), new Date(view[1])] as [Date, Date]) : fullDomain);
  const visible = $derived(data.filter((point) => point.date >= xDomain[0] && point.date <= xDomain[1]));
  const zoomed = $derived(!!view);
  const fullSpan = $derived(fullDomain[1].getTime() - fullDomain[0].getTime());

  // The y axis adapts to the zoom (issue #510): the domain spans the visible sends only, with
  // evenly spaced numeric ticks labeled with their grade. The domain starts one level below the
  // lowest visible send instead of zero (issue #747): grades start at the easiest climbed grade,
  // so a zero baseline left a band of dead whitespace at the bottom of every chart.
  const visibleMaximum = $derived(Math.max(1, ...visible.map((point) => point.reference)));
  const visibleMinimum = $derived(
    visible.length > 0 ? Math.min(...visible.map((point) => point.reference)) : 0,
  );
  const yDomain = $derived(
    [
      visible.length > 0 ? visibleMinimum - 1 : 0,
      (visible.length > 0 ? visibleMaximum : maximum) * 1.05,
    ] as [number, number],
  );

  /** The y rescale is animated (issue #753): zooming and filtering glide to the new domain
   * instead of jumping. Retargeting tweens from the current value, so rapid wheel steps stay
   * smooth. */
  const animatedYDomain = new Tween<[number, number]>([0, 1], { duration: 250 });
  $effect(() => {
    animatedYDomain.target = yDomain;
  });

  /** Grade label of the nearest known reference, for the evenly spaced y ticks (issue #510) */
  function gradeLabelFor(value: number): string {
    let best: string | undefined;
    let bestDistance = Infinity;
    for (const [reference, label] of refLabels) {
      const distance = Math.abs(reference - value);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = label;
      }
    }
    return best ?? "";
  }

  function plotWidth(): number {
    return Math.max(1, width - PADDING.left - PADDING.right);
  }

  function clampView(lo: number, span: number): [number, number] {
    span = Math.min(Math.max(span, Math.min(MIN_SPAN, fullSpan)), fullSpan);
    const fullLo = fullDomain[0].getTime();
    lo = Math.min(Math.max(lo, fullLo), fullLo + fullSpan - span);
    return [lo, lo + span];
  }

  function wheel(node: HTMLElement) {
    const listener = (event: WheelEvent) => {
      if (data.length === 0 || !width) return;
      event.preventDefault();
      // Zooming re-renders the points and destroys the hovered one without a pointerleave:
      // hide the tooltip here, otherwise it would stick inside the chart (issue #547)
      hideTip();
      const rect = wrapper!.getBoundingClientRect();
      const frac = Math.min(1, Math.max(0, (event.clientX - rect.left - PADDING.left) / plotWidth()));
      const [lo, hi] = view ?? [fullDomain[0].getTime(), fullDomain[1].getTime()];
      const anchor = lo + frac * (hi - lo);
      const span = (hi - lo) * Math.exp(event.deltaY * 0.002);
      view = clampView(anchor - frac * span, span);
    };
    node.addEventListener("wheel", listener, { passive: false });
    return { destroy: () => node.removeEventListener("wheel", listener) };
  }

  let panning = $state(false);
  let panStartX = 0;
  let panMoved = 0;
  let panStart: [number, number] | undefined;
  /** Set when a drag turned into a pan, so the following click does not filter */
  let didPan = false;

  function pointerDown(event: PointerEvent) {
    if (event.button !== 0) return;
    panning = true;
    didPan = false;
    panMoved = 0;
    panStartX = event.clientX;
    panStart = view ?? [fullDomain[0].getTime(), fullDomain[1].getTime()];
  }

  function pointerMove(event: PointerEvent) {
    if (!panning || !panStart) return;
    const dx = event.clientX - panStartX;
    panMoved = Math.max(panMoved, Math.abs(dx));
    if (panMoved > 3) {
      didPan = true;
      hideTip();
      const msPerPx = (panStart[1] - panStart[0]) / plotWidth();
      view = clampView(panStart[0] - dx * msPerPx, panStart[1] - panStart[0]);
    }
  }

  function pointerUp() {
    panning = false;
  }

  function resetView() {
    view = undefined;
  }

  // -------------------------------------------------------------------------------------------
  // Hover tooltip (issue #485): route name, grade, style and ascent of the hovered send, via the
  // shared app tooltip (issue #517)
  // -------------------------------------------------------------------------------------------

  function showTip(point: (typeof data)[number], event: PointerEvent) {
    if (panning) return;
    showChartTooltip(event, point.name ?? "Unnamed climb", [
      `${STAT_STYLE_LABELS[point.style as keyof typeof STAT_STYLE_LABELS] ?? point.style} · ${point.grade} · ${point.ascent}`,
      point.date.toISOString().slice(0, 10),
    ]);
  }

  function hideTip() {
    hideChartTooltip();
  }

  function choose(point: (typeof data)[number]) {
    if (didPan) return;
    onclick({ ...point, date: point.date.toISOString().slice(0, 10) });
  }
</script>
<div class="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
  <div class="flex flex-wrap items-center gap-3">
    {#each ascents as ascent (ascent)}
      <span class="inline-flex items-center gap-1">
        <span class="size-2.5 rounded-xs" style:background-color={ascentColor(ascent)}></span>
        {ascent}
      </span>
    {/each}
  </div>
  {#if zoomed}
    <span>Double-click to reset the zoom</span>
  {:else}
    <span>Scroll to zoom, drag to pan</span>
  {/if}
</div>
<div
  class="relative w-full touch-pan-y select-none"
  bind:clientWidth={width}
  bind:this={wrapper}
  role="presentation"
  use:wheel
  class:cursor-grab={zoomed}
  class:cursor-grabbing={panning}
  onpointerdown={pointerDown}
  onpointermove={pointerMove}
  onpointerup={pointerUp}
  onpointercancel={pointerUp}
  onpointerleave={() => {
    pointerUp();
    hideTip();
  }}
  ondblclick={resetView}
>
  {#if width > 0 && data.length > 0}
    <Chart
      data={visible}
      x="date"
      y="reference"
      xDomain={xDomain}
      yDomain={animatedYDomain.current}
      xScale={scaleUtc()}
      yScale={scaleLinear()}
      {width}
      height={resolvedHeight}
      padding={PADDING}
    >
      {#snippet children()}
        <Layer role="img" aria-label="Sends over time">
          <Axis placement="left" ticks={8} grid rule={false} format={gradeLabelFor} />
          <Axis placement="bottom" rule={false} />
          {#each visible as point, i (i)}
            <Point d={point}>
              {#snippet children({ x, y })}
                <circle
                  cx={x}
                  cy={y}
                  r={3.5}
                  fill={ascentColor(point.ascent)}
                  class="cursor-pointer stroke-background stroke-2"
                  role="button"
                  tabindex="0"
                  aria-label="{point.grade} {point.ascent} on {point.date}"
                  onpointerenter={(event) => showTip(point, event)}
                  onpointermove={(event) => showTip(point, event)}
                  onpointerleave={hideTip}
                  onclick={() => choose(point)}
                  onkeydown={(event) => {
                    if (event.key === "Enter" || event.key === " ")
                      choose(point);
                  }}
                ></circle>
              {/snippet}
            </Point>
          {/each}
        </Layer>
      {/snippet}
    </Chart>
  {/if}
</div>
