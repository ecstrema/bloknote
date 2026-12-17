<script lang="ts">
  import { Chart, Layer, Rect, Text } from "layerchart/svg";
  import { scaleBand, scaleLinear } from "d3-scale";
  import { ROUTE_STYLE_COLORS } from "@bloknote/osm-climbing";
  import { hideChartTooltip, showChartTooltip } from "#components/charts/chart-tooltip-shared.svelte.js";
  import type { CountDatum } from "./logbook-stats.js";

  let {
    data,
    selected,
    onclick,
    chartHeight,
  }: {
    data: CountDatum[];
    selected?: string;
    onclick: (datum: CountDatum) => void;
    /** Resizable height in px (issue #508); falls back to the natural size */
    chartHeight?: number;
  } = $props();
  const resolvedHeight = $derived(chartHeight ?? 34);
  const total = $derived(Math.max(1, data.reduce((sum, datum) => sum + datum.count, 0)));
  const segments = $derived.by(() => {
    let offset = 0;
    return data.map((datum) => {
      const segment = { ...datum, start: offset, end: offset + datum.count };
      offset = segment.end;
      return segment;
    });
  });
  let width = $state(0);

  // Hover tooltip (issue #485): follows the pointer via the shared app tooltip (issue #517).
  // Clicking filters, so the tooltip says so like the difficulty histograms (issue #614)
  function showTip(datum: CountDatum, event: PointerEvent) {
    showChartTooltip(event, datum.label, [`${datum.count} logs · ${Math.round((datum.count / total) * 100)}%`], "Click to filter");
  }

  /** Minimum segment width that fits the inline "Label · count" label (issue #570) */
  const INLINE_LABEL_MIN_WIDTH = 76;
</script>

<!-- Container-level pointerleave (issue #547): the hovered segment can be destroyed while
     hovered (e.g. a style filter re-renders the bar), and its pointerleave never fires -->
<div class="relative w-full" bind:clientWidth={width} role="presentation" onpointerleave={hideChartTooltip}>
  {#if width > 0}
    <Chart
      data={segments}
      x="start"
      y="row"
      xDomain={[0, total]}
      yDomain={["all"]}
      xScale={scaleLinear()}
      yScale={scaleBand()}
      height={resolvedHeight}
      {width}
      padding={{ top: 2, right: 0, bottom: 2, left: 0 }}
    >
      {#snippet children({ context })}
        <Layer role="img" aria-label="Climbing styles">
          {#each segments as segment (segment.key)}
            {@const segmentWidth = (context.xScale(segment.end) ?? 0) - (context.xScale(segment.start) ?? 0)}
            <g
              role="button"
              tabindex="0"
              aria-label="Filter {segment.label}: {segment.count}"
              aria-pressed={selected === segment.key}
              class="cursor-pointer outline-none"
              onclick={() => onclick(segment)}
              onkeydown={(event) => {
                if (event.key === "Enter" || event.key === " ") onclick(segment);
              }}
              onpointerenter={(event) => showTip(segment, event)}
              onpointermove={(event) => showTip(segment, event)}
              onpointerleave={hideChartTooltip}
            >
              <Rect
                x={context.xScale(segment.start)}
                y={context.yScale("all")}
                width={segmentWidth}
                height={context.yScale.bandwidth?.()}
                fill={ROUTE_STYLE_COLORS[segment.key as keyof typeof ROUTE_STYLE_COLORS] ?? "var(--muted-foreground)"}
                opacity={selected === segment.key ? 1 : 0.8}
              />
              {#if segmentWidth >= INLINE_LABEL_MIN_WIDTH}
                <!-- The legend below stays for the narrow segments; wide ones carry their info
                     inline (issue #570) -->
                <Text
                  x={(context.xScale(segment.start) ?? 0) + segmentWidth / 2}
                  y={context.yScale("all")}
                  dy={context.yScale.bandwidth?.() ? context.yScale.bandwidth!() / 2 : 0}
                  textAnchor="middle"
                  dominantBaseline="middle"
                  fontSize={11}
                  fill="#ffffff"
                  stroke="rgb(0 0 0 / 0.5)"
                  strokeWidth={2.5}
                >
                  {segment.label} · {segment.count}
                </Text>
              {/if}
            </g>
          {/each}
        </Layer>
      {/snippet}
    </Chart>
  {/if}
</div>
<div class="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
  {#each data as datum (datum.key)}
    <!-- The legend entries are the readable "climber type climbs": clicking filters just like
         the bar segments above, and hovering shows the same shared tooltip (issue #614) -->
    <button
      type="button"
      class="cursor-pointer rounded-sm outline-none underline-offset-2 hover:text-foreground hover:underline focus-visible:underline"
      aria-pressed={selected === datum.key}
      aria-label="Filter {datum.label}: {datum.count}"
      onclick={() => onclick(datum)}
      onpointerenter={(event) => showTip(datum, event)}
      onpointermove={(event) => showTip(datum, event)}
      onpointerleave={hideChartTooltip}
    >
      <span class="font-medium text-foreground">{datum.count}</span> {datum.label}
    </button>
  {/each}
</div>
