<script lang="ts" generics="T extends ScaleId">
  import { Axis, Chart, Layer, Text } from "layerchart/svg";
  import { scaleBand, scaleLinear } from "d3-scale";
  import {
    allScales,
    getGradeFromReference,
    getReference,
    getScale,
    type GradeType,
    type Scale,
    type ScaleId,
  } from "@bloknote/holy-grade";
  import { goto } from "$app/navigation";
  import { building } from "$app/env";
  import { page } from "$app/state";
  import { resolve } from "$app/paths";
  import { mode } from "#lib/data/mode.svelte.js";
  import { getColorFromGrade } from "#lib/data/network/grade.js";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import { gradingScales } from "#lib/data/grading-scales.svelte.js";
  import { Select } from "#components/ui/select/index.js";
  import GradeSelect from "#components/grade/grade-select.svelte";

  let { scales }: { scales: Scale<T>[] } = $props();
  let hoveredReference = $state<number>();
  let usage = $state<Record<string, number>>();
  let width = $state(0);

  /** Deep link (?ref=&scale=): a grade picked on another comparison tab lands on this one (issue #699) */
  function referenceFromUrl(): number | undefined {
    const reference = Number(page.url.searchParams.get("ref"));
    return Number.isFinite(reference) && reference > 0 ? reference : undefined;
  }
  // The query params cannot be read while prerendering: the deep links resolve once hydrated
  let selectedReference = $state<number | undefined>(building ? undefined : referenceFromUrl());
  let pickedScaleId = $state<string>(building ? "" : (page.url.searchParams.get("scale") ?? ""));
  let pickedGrade = $state("");

  /**
   * The scale labelling the shared difficulty axis (issue #478): difficulty references are plain
   * numbers, so a normal linear axis picks sensible tick values and each number is replaced by
   * its equivalent grade. The user's preferred scale is used when it serves the chart's grade
   * type, the first displayed scale otherwise.
   */
  const labelScale = $derived.by(() => {
    const type = scales[0]!.gradeType;
    if (type === "route" || type === "boulder" || type === "viaFerrata") {
      const preferred = getScale(gradingScales.effective(type));
      if (preferred && (preferred.gradeType === type || (preferred.alsoFor?.includes(type) ?? false))) {
        return preferred;
      }
    }
    return scales[0]!;
  });

  /** The comparison tab serving each grade type (issue #699) */
  type ComparisonTab =
    | "grade-comparison/route"
    | "grade-comparison/boulder"
    | "grade-comparison/ice"
    | "grade-comparison/alpinism"
    | "grade-comparison/via-ferrata"
    | "grade-comparison/aid"
    | "grade-comparison/danger";
  const TAB_OF_TYPE: Record<GradeType, ComparisonTab> = {
    route: "grade-comparison/route",
    boulder: "grade-comparison/boulder",
    ice: "grade-comparison/ice",
    alpinism: "grade-comparison/alpinism",
    viaFerrata: "grade-comparison/via-ferrata",
    aid: "grade-comparison/aid",
    danger: "grade-comparison/danger",
  };
  const TYPE_LABEL: Record<GradeType, string> = {
    route: "Route",
    boulder: "Boulder",
    ice: "Ice",
    alpinism: "Alpinism",
    viaFerrata: "Via ferrata",
    aid: "Aid",
    danger: "Danger",
  };
  const PICKER_TYPE_ORDER: GradeType[] = ["route", "boulder", "ice", "alpinism", "viaFerrata", "aid", "danger"];
  const SCALES_BY_TYPE = new Map<GradeType, Scale[]>();
  for (const scale of allScales) {
    const list = SCALES_BY_TYPE.get(scale.gradeType) ?? [];
    list.push(scale);
    SCALES_BY_TYPE.set(scale.gradeType, list);
  }

  const currentTab = $derived(TAB_OF_TYPE[scales[0]!.gradeType]);
  /** The scale the picker above the chart shows; defaults to the axis label scale (issue #699) */
  const pickerScaleId = $derived(pickedScaleId || labelScale.id);
  const pickerScale = $derived(getScale(pickerScaleId as ScaleId) ?? labelScale);

  const references = $derived(
    [...new Set(scales.flatMap((scale) => [...scale.gradeMapping.values()]))].sort((a, b) => a - b),
  );
  const rows = $derived(
    references.map((reference) => ({
      reference,
      grades: Object.fromEntries(
        scales.map((scale) => [scale.id, getGradeFromReference(reference, scale) ?? ""]),
      ) as Record<T, string>,
    })),
  );
  /** One point per grade of every scale: x = scale, y = absolute difficulty reference (issue #366) */
  const points = $derived(
    scales.flatMap((scale) =>
      [...scale.gradeMapping].map(([grade, ref]) => ({ scaleId: scale.id, grade, ref, scale })),
    ),
  );
  const xDomain = $derived(scales.map((scale) => scale.id));
  const yDomain = $derived([references[0]! - 1, (references.at(-1) ?? 0) + 1]);
  const height = $derived(
    Math.min(1100, Math.max(380, ((references.at(-1) ?? 0) - (references[0] ?? 0)) * 10)),
  );
  const padding = { top: 12, right: 12, bottom: 44, left: 40 };
  // A selected level is frozen: the pointer cannot move the highlight until it is released (issue #699)
  const activeReference = $derived(selectedReference ?? hoveredReference);
  const selected = $derived(rows.find((row) => row.reference === activeReference));

  /** One grade label per scale on the guide line: alternates overlap there and live in the summary (issue #699) */
  const activeLabels = $derived.by(() => {
    const labels = new Map<string, string>();
    if (activeReference !== undefined) {
      for (const point of points) {
        if (point.ref !== activeReference || labels.has(point.scaleId)) continue;
        labels.set(point.scaleId, point.grade);
      }
    }
    return labels;
  });

  /** All grades of each scale at the frozen difficulty: alternates are shown in the summary only
   * once a level is selected, not while it merely follows the pointer (issue #699) */
  const selectedAlternates = $derived.by(() => {
    const alternates = new Map<string, string[]>();
    if (selectedReference !== undefined) {
      for (const point of points) {
        if (point.ref !== selectedReference) continue;
        const grades = alternates.get(point.scaleId) ?? [];
        grades.push(point.grade);
        alternates.set(point.scaleId, grades);
      }
    }
    return alternates;
  });

  $effect(() => {
    if (!localDb.ready) return;
    let cancelled = false;
    localDb
      .getGradeUsage()
      .then((next) => {
        if (!cancelled) usage = next;
      })
      .catch((error: unknown) => console.error("Failed to count grade tags:", error));
    return () => {
      cancelled = true;
    };
  });

  function osmTag(scale: Scale<T>): string | undefined {
    if (scale.id === "Huesler") return "via_ferrata_scale";
    return scale.osmTagName ? `climbing:grade:${scale.osmTagName}` : undefined;
  }

  function choose(reference: number, event?: KeyboardEvent) {
    if (event && event.key !== "Enter" && event.key !== " ") return;
    event?.preventDefault();
    selectedReference = selectedReference === reference ? undefined : reference;
  }

  /** Applies a grade picked in the picker above the chart: selects it on this chart, or switches
   * to the tab serving the picked scale and selects it there (issue #699) */
  function applyPickedGrade(grade: string) {
    pickedGrade = grade;
    if (!grade) {
      selectedReference = undefined;
      return;
    }
    const reference = getReference(grade, pickerScale);
    if (reference === undefined) return;
    const tab = TAB_OF_TYPE[pickerScale.gradeType];
    if (tab === currentTab) {
      selectedReference = reference;
    } else {
      void goto(resolve(tab) + `?ref=${reference}&scale=${pickerScale.id}`);
    }
  }

  // The picker mirrors the grade selected on the chart, in the scale it shows (issue #699)
  $effect(() => {
    if (selectedReference === undefined) {
      pickedGrade = "";
      return;
    }
    pickedGrade = getGradeFromReference(selectedReference, pickerScale) ?? "";
  });

  /** Snaps a pointer position on the chart to the nearest difficulty reference (issue #699) */
  function hoverFromPointer(event: PointerEvent, yScale: { invert?: (value: number) => number }): number | undefined {
    const invert = yScale.invert;
    if (!invert) return undefined;
    const rect = (event.currentTarget as SVGSVGElement).getBoundingClientRect();
    // The layer spans the whole chart: the plot itself starts below the top padding
    const value = invert(event.clientY - rect.top - padding.top);
    if (!Number.isFinite(value)) return undefined;
    let nearest = references[0]!;
    for (const reference of references) {
      if (Math.abs(reference - value) < Math.abs(nearest - value)) nearest = reference;
    }
    return nearest;
  }
</script>

<div class="flex min-w-0 flex-col gap-5">
  <div class="flex flex-wrap items-center gap-2">
    <Select
      aria-label="Grading scale"
      class="h-8 w-auto py-0 text-xs"
      bind:value={() => pickerScaleId, (id) => {
        pickedScaleId = id;
        pickedGrade = "";
      }}
    >
      {#each PICKER_TYPE_ORDER as type (type)}
        <optgroup label={TYPE_LABEL[type]}>
          {#each SCALES_BY_TYPE.get(type) ?? [] as pickerScaleOption (pickerScaleOption.id)}
            <option value={pickerScaleOption.id}>{pickerScaleOption.id}</option>
          {/each}
        </optgroup>
      {/each}
    </Select>
    <GradeSelect bind:value={() => pickedGrade, applyPickedGrade} scale={pickerScale} placeholder="Pick a grade" />
  </div>

  <div class="max-h-[70vh] min-w-0 overflow-auto rounded-md border" aria-label="Grade comparison chart">
    <div bind:clientWidth={width} style:min-width={`${scales.length * 112}px`}>
      {#if width > 0}
        <Chart
          data={points}
          x="scaleId"
          y="ref"
          {xDomain}
          {yDomain}
          xScale={scaleBand().paddingInner(0.55).paddingOuter(0.35)}
          yScale={scaleLinear()}
          {height}
          {width}
          {padding}
        >
          {#snippet children({ context })}
            <Layer
              role="img"
              aria-label="Grade comparison point cloud"
              onpointermove={(event) => {
                // The highlight follows the height of the pointer, not the tiny dots (issue #699)
                if (selectedReference !== undefined) return;
                hoveredReference = hoverFromPointer(event, context.yScale);
              }}
              onpointerleave={() => (hoveredReference = undefined)}
              onclick={() => {
                // Clicking freezes the level at the pointer; clicking again follows it again (issue #699)
                selectedReference = selectedReference === undefined ? hoveredReference : undefined;
              }}
            >
              <!-- The linear difficulty axis, tick numbers replaced by equivalent grades (issue #478) -->
              <Axis
                placement="left"
                grid
                rule={false}
                format={(reference: number) => getGradeFromReference(reference, labelScale) ?? ""}
              />
              <Axis placement="bottom" format={() => ""} rule />
              <!-- Scale labels along the bottom -->
              {#each scales as scale (scale.id)}
                {@const cx = (context.xScale(scale.id) ?? 0) + (context.xScale.bandwidth?.() ?? 0) / 2}
                <text
                  x={cx}
                  y={(context.yScale(yDomain[0]) ?? 0) + 18}
                  text-anchor="middle"
                  class="fill-foreground"
                  font-size="11"
                  font-weight="600"
                >
                  {scale.flags} {scale.id}
                </text>
                <text
                  x={cx}
                  y={(context.yScale(yDomain[0]) ?? 0) + 32}
                  text-anchor="middle"
                  class="fill-muted-foreground"
                  font-size="9"
                >
                  {scale.usedIn}
                </text>
              {/each}
              <!-- Guide line + equivalent grade labels of the hovered/selected difficulty level -->
              {#if activeReference !== undefined && context.yScale(activeReference) !== undefined}
                {@const y = context.yScale(activeReference)!}
                {@const first = context.xScale(xDomain[0]) ?? 0}
                {@const last = (context.xScale(xDomain.at(-1)!) ?? 0) + (context.xScale.bandwidth?.() ?? 0)}
                <line x1={first - 6} x2={last + 6} {y} class="stroke-border" stroke-dasharray="4 3" />
                <!-- One label per scale on the guide line: alternates overlap and live in the summary below -->
                {#each activeLabels as [scaleId, grade] (scaleId)}
                  {@const cx = (context.xScale(scaleId) ?? 0) + (context.xScale.bandwidth?.() ?? 0) / 2}
                  <Text
                    x={cx}
                    y={y - 10}
                    textAnchor="middle"
                    fontSize={11}
                    value={grade}
                    class="fill-foreground font-semibold"
                  />
                {/each}
              {/if}
              {#each points as point (`${point.scaleId}:${point.grade}`)}
                {@const cx = (context.xScale(point.scaleId) ?? 0) + (context.xScale.bandwidth?.() ?? 0) / 2}
                {@const cy = context.yScale(point.ref) ?? 0}
                {@const active = activeReference === point.ref}
                {@const dimmed = activeReference !== undefined && !active}
                <g
                  role="button"
                  tabindex="0"
                  aria-label="{point.scale.name}: {point.grade}"
                  aria-pressed={selectedReference === point.ref}
                  class="cursor-pointer outline-none"
                  onkeydown={(event) => choose(point.ref, event)}
                  onfocus={() => {
                    if (selectedReference === undefined) hoveredReference = point.ref;
                  }}
                >
                  <title>
                    {point.scale.flags} {point.scale.name}: {point.grade} · level {point.ref} · ≈{getGradeFromReference(point.ref, labelScale)}
                  </title>
                  {#if active}
                    <circle {cx} {cy} r={8} class="fill-accent/50" />
                  {/if}
                  <circle
                    {cx}
                    {cy}
                    r={active ? 4.5 : 3.5}
                    fill={getColorFromGrade(point.grade, point.scaleId, mode.current === "dark")}
                    opacity={dimmed ? 0.3 : 1}
                  />
                </g>
              {/each}
            </Layer>
          {/snippet}
        </Chart>
      {/if}
    </div>
  </div>

  {#if selected}
    <section class="rounded-md border p-4" aria-live="polite">
      <p class="text-xs font-semibold uppercase text-muted-foreground">Equivalent grades</p>
      <p class="mt-1 text-sm text-muted-foreground">
        Move the pointer over the chart to compare a level across these scales; click to freeze it.
      </p>
      <div class="mt-3 grid gap-2 sm:grid-cols-2">
        {#each scales as scale (scale.id)}
          <div class="flex items-center justify-between gap-3 rounded bg-muted/40 px-3 py-2">
            <span class="text-xs text-muted-foreground">{scale.name}</span>
            <!-- Alternate grades of a scale appear only once the level is frozen (issue #699) -->
            <span class="font-semibold">
              {selectedAlternates.get(scale.id)?.join(" / ") ?? selected.grades[scale.id]}
            </span>
          </div>
        {/each}
      </div>
    </section>
  {:else}
    <p class="text-xs text-muted-foreground">
      Move the pointer over the chart to see a level's equivalents across all displayed scales; click to freeze it.
    </p>
  {/if}

  <section class="flex flex-col gap-3" aria-label="About these scales">
    <h2 class="text-lg font-semibold">About these scales</h2>
    <div class="grid gap-3 sm:grid-cols-2">
      {#each scales as scale (scale.id)}
        <article class="rounded-md border p-4">
          <h3 class="font-semibold">{scale.flags} {scale.name}</h3>
          <p class="mt-1 text-sm text-muted-foreground">{scale.description}</p>
          <dl class="mt-3 grid gap-1 text-xs">
            <div class="flex justify-between gap-3">
              <dt class="text-muted-foreground">Range</dt>
              <dd class="text-right">{[...scale.gradeMapping.keys()][0]}–{[...scale.gradeMapping.keys()].at(-1)}</dd>
            </div>
            {#if scale.usedIn}
              <div class="flex justify-between gap-3">
                <dt class="text-muted-foreground">Used in</dt>
                <dd class="text-right">{scale.usedIn}</dd>
              </div>
            {/if}
            {#if osmTag(scale)}
              <div class="flex justify-between gap-3">
                <dt class="text-muted-foreground">OSM tag</dt>
                <dd class="break-all text-right"><code>{osmTag(scale)}</code></dd>
              </div>
            {/if}
            <div class="flex justify-between gap-3">
              <dt class="text-muted-foreground">In downloaded OSM data</dt>
              <dd class="text-right">
                {usage
                  ? (usage[scale.id] ?? 0).toLocaleString()
                  : localDb.ready
                    ? "Counting…"
                    : localDb.status === "downloading"
                      ? "Downloading all data..."
                      : "Download all data to see"}
              </dd>
            </div>
          </dl>
        </article>
      {/each}
    </div>
  </section>
</div>
