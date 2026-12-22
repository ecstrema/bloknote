<script lang="ts">
  import { Axis, Chart, Layer, Rect, Text } from "layerchart/svg";
  import { scaleBand, scaleLinear } from "d3-scale";
  import {
    countInGradeBin,
    getGradeBins,
    STAT_STYLE_COLORS,
    STAT_STYLE_LABELS,
    type GradeBin,
    type StatDisciplineSummary,
    type StatStyleKey,
  } from "@bloknote/osm-climbing";
  import type { ScaleId } from "@bloknote/holy-grade";
  import { Button } from "#components/ui/button/index.js";
  import { hideChartTooltip, showChartTooltip } from "./chart-tooltip-shared.svelte.js";
  import plural from "../../../locales/plural.js";
  import { i18n } from "#lib/i18n.svelte.js";

  let {
    stats,
    scale,
    label,
    selectedBin,
    selectedStyle,
    onselect,
    onempty,
    onselectall,
    onselectstyle,
    onselectungraded,
    compact = false,
    chartHeight,
    /** One column per individual grade instead of the coarse bins (issue #760): shown when a
     * narrow range is filtered or the chart is expanded, so the smaller steps become visible */
    fine = false,
    /** Displayed grade of each reference ranking value, labeling the fine columns */
    gradeLabels,
  }: {
    stats: StatDisciplineSummary;
    scale: ScaleId;
    label: string;
    selectedBin?: string;
    selectedStyle?: StatStyleKey;
    onselect: (bin: GradeBin, style?: StatStyleKey, count?: number) => void;
    onempty: (label: string) => void;
    onselectall: (count: number) => void;
    onselectstyle: (style: StatStyleKey, count: number) => void;
    onselectungraded: (count: number) => void;
    compact?: boolean;
    /** Resizable height in px (issue #508); falls back to the natural size */
    chartHeight?: number;
    fine?: boolean;
    gradeLabels?: Record<number, string>;
  } = $props();

  const bins = $derived.by(() => {
    if (!fine) return getGradeBins(scale);
    // The fine columns are the grades actually present, each counting exactly its reference value
    const refs = new Set<number>();
    for (const style of stats.styles) for (const rank of Object.keys(style.grades)) refs.add(Number(rank));
    return [...refs]
      .sort((a, b) => a - b)
      .map((ref) => ({
        id: `${scale}:${ref}`,
        label: gradeLabels?.[ref] ?? String(ref),
        min: ref - 0.5,
        max: ref + 0.5,
      }));
  });
  const styles = $derived.by(() => {
    const result: Partial<Record<StatStyleKey, (typeof stats.styles)[number]>> = {};
    for (const style of stats.styles) {
      const existing = result[style.style];
      if (!existing) {
        result[style.style] = { ...style, grades: { ...style.grades } };
        continue;
      }
      existing.total += style.total;
      existing.ungraded += style.ungraded;
      for (const [rank, count] of Object.entries(style.grades)) {
        existing.grades[rank] = (existing.grades[rank] ?? 0) + count;
      }
    }
    return Object.values(result);
  });
  const segments = $derived.by(() => {
    const result: {
      bin: GradeBin;
      binId: string;
      style: StatStyleKey;
      count: number;
      bottom: number;
      top: number;
    }[] = [];
    for (const bin of bins) {
      let bottom = 0;
      for (const style of styles) {
        const count = countInGradeBin(stats, bin, style.style);
        if (count === 0) continue;
        result.push({
          bin,
          binId: bin.id,
          style: style.style,
          count,
          bottom,
          top: bottom + count,
        });
        bottom += count;
      }
    }
    return result;
  });
  const maximum = $derived(
    Math.max(1, ...bins.map((bin) => countInGradeBin(stats, bin))),
  );
  const resolvedHeight = $derived(chartHeight ?? (compact ? 140 : 170));
  const padding = $derived(
    compact
      ? { top: 4, right: 4, bottom: 32, left: 24 }
      : { top: 8, right: 6, bottom: 36, left: 28 },
  );
  const xDomain = $derived(bins.map((bin) => bin.id));
  const labelById = $derived(new Map(bins.map((bin) => [bin.id, bin.label])));
  let width = $state(0);

  function choose(
    bin: GradeBin,
    style?: StatStyleKey,
    count = 0,
    event?: KeyboardEvent,
  ) {
    if (count === 0) {
      onempty(bin.label);
      return;
    }
    if (event && event.key !== "Enter" && event.key !== " ") return;
    event?.preventDefault();
    onselect(bin, style, count);
  }

  // Hover tooltip (issue #485): per-style breakdown of the hovered grade bin, or the hovered
  // stacked segment. The shared app tooltip follows the pointer (issue #517).
  function binLines(bin: GradeBin): string[] {
    return styles
      .map((style) => ({ style, count: countInGradeBin(stats, bin, style.style) }))
      .filter((entry) => entry.count > 0)
      .map((entry) => `${STAT_STYLE_LABELS[entry.style.style]}: ${entry.count}`);
  }

  function showBinTip(bin: GradeBin, binCount: number, event: PointerEvent) {
    if (binCount === 0) {
      hideChartTooltip();
      return;
    }
    showChartTooltip(event, `${bin.label} · ${plural(binCount, ["# climb", "# climbs"], i18n.locale)}`, binLines(bin), "Click to filter");
  }

  function showSegmentTip(segment: (typeof segments)[number], event: PointerEvent) {
    showChartTooltip(
      event,
      `${STAT_STYLE_LABELS[segment.style] ?? segment.style} · ${segment.bin.label}`,
      [plural(segment.count, ["# climb", "# climbs"], i18n.locale) ?? `${segment.count} climbs`],
      "Click to filter",
    );
  }
</script>

<figure
  class="flex min-w-0 flex-col gap-2"
  aria-label="{label} grade distribution"
>
  <figcaption class="flex items-baseline justify-between gap-2">
    <Button
      variant="ghost"
      size="sm"
      class="-ml-2 justify-start"
      aria-pressed={selectedBin === undefined && selectedStyle === undefined}
      onclick={() => onselectall(stats.total)}
      title="Filter all {label.toLowerCase()}"
    >
      <span class="font-semibold">{label}</span>
      <span class="text-xs text-muted-foreground">
        {plural(stats.total, ["# climb", "# climbs"], i18n.locale)} · {scale}
      </span>
    </Button>
  </figcaption>
  <div class="flex w-full max-w-md flex-wrap gap-1">
    {#each styles as style (style.style)}
      <Button
        variant="ghost"
        size="xs"
        class={selectedBin === undefined && selectedStyle === style.style
          ? "bg-muted"
          : ""}
        aria-pressed={selectedBin === undefined &&
          selectedStyle === style.style}
        onclick={() => onselectstyle(style.style, style.total)}
        title="Filter by {STAT_STYLE_LABELS[style.style]}"
      >
        <span
          class="size-2.5 rounded-xs"
          style:background-color={STAT_STYLE_COLORS[style.style]}
        ></span>
        <span class="text-muted-foreground">
          {STAT_STYLE_LABELS[style.style]}:
        </span>
        <span class="font-medium">{style.total}</span>
      </Button>
    {/each}
    {#if stats.ungraded > 0}
      <Button
        variant="ghost"
        size="xs"
        onclick={() => onselectungraded(stats.ungraded)}
        title="Filter ungraded {label.toLowerCase()}"
      >
        <span class="font-medium">{stats.ungraded}</span>
        <span class="text-muted-foreground">ungraded</span>
      </Button>
    {/if}
  </div>
  <div
    class={fine
      ? "relative w-full min-w-0"
      : compact
        ? "relative w-full max-w-72 min-w-0"
        : "relative w-full max-w-md min-w-0"}
    bind:clientWidth={width}
    role="presentation"
    onpointerleave={hideChartTooltip}
  >
    {#if width > 0}
      <Chart
        data={segments}
        x="binId"
        y="top"
        yDomain={[0, maximum]}
        {xDomain}
        xScale={scaleBand().paddingInner(0.24).paddingOuter(0.12)}
        yScale={scaleLinear()}
        height={resolvedHeight}
        {width}
        {padding}
      >
        {#snippet children({ context })}
          <Layer role="img" aria-label="{label} climbs by {scale} grade">
            <Axis
              placement="left"
              ticks={maximum <= 5 ? maximum + 1 : 5}
              grid
              rule={false}
            />
            <Axis placement="bottom" format={() => ""} rule />
            {#each bins as bin (bin.id)}
              {@const x = context.xScale(bin.id) ?? 0}
              {@const barWidth = context.xScale.bandwidth?.() ?? 0}
              {@const binCount = countInGradeBin(stats, bin)}
              {@const allSelected =
                selectedBin === bin.id && selectedStyle === undefined}
              <g
                role="button"
                tabindex={binCount > 0 ? 0 : -1}
                aria-disabled={binCount === 0}
                aria-label="Filter all {labelById.get(
                  bin.id,
                )} {label.toLowerCase()}"
                aria-pressed={allSelected}
                class="group cursor-pointer outline-none"
                onclick={() => choose(bin, undefined, binCount)}
                onkeydown={(event) => choose(bin, undefined, binCount, event)}
                onpointerenter={(event) => showBinTip(bin, binCount, event)}
                onpointermove={(event) => showBinTip(bin, binCount, event)}
                onpointerleave={hideChartTooltip}
              >
                <Rect
                  x={x - 4}
                  y={context.yScale(maximum) ?? 0}
                  width={barWidth + 8}
                  height={(context.yScale(0) ?? 0) -
                    (context.yScale(maximum) ?? 0)}
                  rx={3}
                  class={allSelected
                    ? "fill-accent/50"
                    : "fill-transparent transition-colors group-hover:fill-accent/40 group-focus-visible:fill-accent/40"}
                />
                <text
                  x={x + barWidth / 2}
                  y={(context.yScale(0) ?? 0) + 19}
                  text-anchor="middle"
                  class="fill-muted-foreground group-hover:fill-foreground group-hover:underline"
                  font-size="10"
                >
                  {labelById.get(bin.id)}
                </text>
              </g>
            {/each}
            {#each segments as segment (`${segment.bin.id}:${segment.style}`)}
              {@const x = context.xScale(segment.bin.id) ?? 0}
              {@const barWidth = context.xScale.bandwidth?.() ?? 0}
              {@const y = context.yScale(segment.top) ?? 0}
              {@const segmentBottom = context.yScale(segment.bottom) ?? y}
              {@const selected =
                selectedBin === segment.bin.id &&
                selectedStyle === segment.style}
              <g
                role="button"
                tabindex="0"
                aria-label="{plural(segment.count, ['# climb', '# climbs'], i18n.locale)} · {STAT_STYLE_LABELS[
                  segment.style
                ]} at {segment.bin.label}"
                aria-pressed={selected}
                class="group cursor-pointer outline-none"
                onclick={() =>
                  choose(segment.bin, segment.style, segment.count)}
                onkeydown={(event) =>
                  choose(segment.bin, segment.style, segment.count, event)}
                onpointerenter={(event) => showSegmentTip(segment, event)}
                onpointermove={(event) => showSegmentTip(segment, event)}
                onpointerleave={(event) => showBinTip(segment.bin, countInGradeBin(stats, segment.bin), event)}
              >
                <Rect
                  {x}
                  {y}
                  width={barWidth}
                  height={Math.max(1, segmentBottom - y)}
                  rx={2}
                  fill={STAT_STYLE_COLORS[segment.style]}
                  opacity={selected ? 1 : 0.82}
                  class="transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                />
                {#if segment.count >= 2 && segmentBottom - y >= 18}
                  <Text
                    x={x + barWidth / 2}
                    y={y + (segmentBottom - y) / 2}
                    verticalAnchor="middle"
                    textAnchor="middle"
                    fontSize={10}
                    value={String(segment.count)}
                    class="pointer-events-none fill-background font-semibold"
                  />
                {/if}
              </g>
            {/each}
          </Layer>
        {/snippet}
      </Chart>
    {/if}
  </div>
</figure>
