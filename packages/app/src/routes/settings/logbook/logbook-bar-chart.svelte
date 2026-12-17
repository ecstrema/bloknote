<script lang="ts">
  import { Axis, Chart, Layer, Rect, Text } from "layerchart/svg";
  import { scaleBand, scaleLinear } from "d3-scale";
  import { hideChartTooltip, showChartTooltip } from "#components/charts/chart-tooltip-shared.svelte.js";
  import type { CountDatum } from "./logbook-stats.js";

  let {
    data,
    selected,
    label,
    color = "var(--primary)",
    onclick,
    chartHeight,
  }: {
    data: CountDatum[];
    selected?: string;
    label: string;
    color?: string | ((datum: CountDatum) => string);
    onclick: (datum: CountDatum) => void;
    /** Resizable height in px (issue #508); falls back to the natural size */
    chartHeight?: number;
  } = $props();

  const resolvedHeight = $derived(chartHeight ?? 170);

  const maximum = $derived(Math.max(1, ...data.map((datum) => datum.count)));
  let width = $state(0);

  function choose(datum: CountDatum, event?: KeyboardEvent) {
    if (event && event.key !== "Enter" && event.key !== " ") return;
    event?.preventDefault();
    onclick(datum);
  }

  // Hover tooltip (issue #485): follows the pointer via the shared app tooltip (issue #517)
  function showTip(datum: CountDatum, event: PointerEvent) {
    showChartTooltip(event, datum.label, [`${datum.count} ${label.toLowerCase()}`], "Click to filter");
  }
</script>

<!-- Leaving the chart hides the tooltip at the container level too: the hovered <g> can be
     destroyed while hovered (e.g. by a filter click re-rendering the bars), in which case its
     own pointerleave never fires and the tooltip would stay (issue #547) -->
<div class="relative w-full" bind:clientWidth={width} role="presentation" onpointerleave={hideChartTooltip}>
  {#if width > 0}
    <Chart
      {data}
      x="key"
      y="count"
      xDomain={data.map((datum) => datum.key)}
      yDomain={[0, maximum]}
      xScale={scaleBand().padding(0.25)}
      yScale={scaleLinear()}
      {width}
      height={resolvedHeight}
      padding={{ top: 8, right: 8, bottom: 34, left: 28 }}
    >
    {#snippet children({ context })}
      <Layer role="img" aria-label={label}>
        <Axis placement="left" ticks={maximum <= 5 ? maximum + 1 : 5} grid rule={false} />
        <Axis placement="bottom" format={() => ""} rule={false} />
        {#each data as datum (datum.key)}
          {@const x = context.xScale(datum.key) ?? 0}
          {@const width = context.xScale.bandwidth?.() ?? 0}
          {@const y = context.yScale(datum.count) ?? 0}
          <g
            role="button"
            tabindex="0"
            aria-label="Filter {datum.label}: {datum.count}"
            aria-pressed={selected === datum.key}
            class="group cursor-pointer outline-none"
            onclick={() => choose(datum)}
            onkeydown={(event) => choose(datum, event)}
            onpointerenter={(event) => showTip(datum, event)}
            onpointermove={(event) => showTip(datum, event)}
            onpointerleave={hideChartTooltip}
          >
            <Rect
              {x}
              {y}
              {width}
              height={Math.max(0, (context.yScale(0) ?? 0) - y)}
              rx={2}
              fill={typeof color === "function" ? color(datum) : color}
              opacity={selected === datum.key ? 1 : 0.78}
              class="transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
            />
            {#if datum.count > 0 && (context.yScale(0) ?? 0) - y > 14}
              <Text
                x={x + width / 2}
                y={y + 3}
                verticalAnchor="start"
                textAnchor="middle"
                fontSize={10}
                value={String(datum.count)}
                class="pointer-events-none fill-background font-semibold"
              />
            {/if}
            <text
              x={x + width / 2}
              y={(context.yScale(0) ?? 0) + 18}
              text-anchor="middle"
              class="fill-muted-foreground text-[9px] capitalize"
            >
              {datum.label}
            </text>
          </g>
        {/each}
      </Layer>
    {/snippet}
  </Chart>
  {/if}
</div>
