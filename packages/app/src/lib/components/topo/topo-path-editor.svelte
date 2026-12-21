<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { TerraDraw, TerraDrawSelectMode } from "terra-draw";
  import { EDIT_HANDLES } from "#components/edit-handles.js";
  import { TerraDrawImageAdapter, type DrawnPoint } from "./image-draw-adapter.js";
  import type { RoutePoint } from "./topo-helpers.js";

  /**
   * Editing of a route path on its image with Terra Draw, like the cliff ways on the map (issue
   * #716): drag a point to move it, drag a midpoint to insert one, tap a point to select it and
   * tap anywhere else to extend the path. The points look like the map's. `onchange` receives
   * every change, with `commit` false while a drag is still in progress.
   */
  let {
    points,
    selectedPoint = $bindable(),
    zoom,
    onchange,
  }: {
    points: RoutePoint[];
    selectedPoint?: number;
    /** The zoom of the viewer, so the handles keep their size on screen */
    zoom: number;
    onchange: (points: RoutePoint[], commit: boolean) => void;
  } = $props();

  let element: HTMLDivElement;
  let midPoints = $state<DrawnPoint[]>([]);
  let draw: TerraDraw | undefined;
  let featureId: string | number | undefined;

  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const round = (value: number) => Math.round(value * 1e6) / 1e6;
  const toCoordinates = (list: RoutePoint[]) => list.map((p) => [round(p.x), round(-p.y)]);

  /** Applies a Terra Draw change: a drag moves a point, a midpoint drag inserts one before it (the
   * @wc-ignore comments keep the GeoJSON identifiers out of the translations) */
  function applyDrawChange() {
    const feature = featureId === undefined ? undefined : draw?.getSnapshotFeature(featureId);
    // @wc-ignore
    if (feature?.geometry.type !== "LineString") return;
    const coordinates = feature.geometry.coordinates as [number, number][];
    const current = toCoordinates(points);
    let base = points;
    if (coordinates.length === points.length + 1) {
      const at = coordinates.findIndex(([x, y], i) => current[i]?.[0] !== x || current[i]?.[1] !== y);
      const inserted = { x: 0, y: 0, marker: "", dottedAfter: points[at - 1]?.dottedAfter ?? false };
      base = [...points.slice(0, at), inserted, ...points.slice(at)];
    } else if (coordinates.length !== points.length) return;
    if (base === points && coordinates.every(([x, y], i) => current[i]![0] === x && current[i]![1] === y)) return;
    onchange(
      base.map((point, i) => ({ ...point, x: clamp(coordinates[i]![0]), y: clamp(-coordinates[i]![1]) })),
      false,
    );
  }

  /** Loads the points into Terra Draw: a line needs two points, a shorter path is only tapped */
  function syncDraw(coordinates: number[][]) {
    if (!draw) return;
    if (coordinates.length < 2) {
      if (featureId !== undefined && draw.hasFeature(featureId)) draw.removeFeatures([featureId]);
      featureId = undefined;
    } else if (featureId === undefined) {
      // @wc-ignore
      const [added] = draw.addFeatures([
        { type: "Feature", geometry: { type: "LineString", coordinates }, properties: { mode: "select" } },
      ]);
      featureId = added?.valid ? added.id : undefined;
      if (featureId !== undefined) draw.selectFeature(featureId);
    } else if (JSON.stringify(draw.getSnapshotFeature(featureId)?.geometry.coordinates) !== JSON.stringify(coordinates)) {
      // @wc-ignore
      draw.updateFeatureGeometry(featureId, { type: "LineString", coordinates });
    }
  }

  $effect(() => {
    const coordinates = toCoordinates(points);
    untrack(() => syncDraw(coordinates));
  });

  onMount(() => {
    const select = new TerraDrawSelectMode({
      pointerDistance: 20,
      allowManualDeselection: false,
      keyEvents: null,
      flags: {
        select: {
          feature: {
            draggable: false,
            coordinates: { draggable: true, midpoints: { draggable: true }, deletable: false },
          },
        },
      },
    });
    draw = new TerraDraw({
      adapter: new TerraDrawImageAdapter(element, (drawn) => (midPoints = drawn.filter((p) => p.midPoint))),
      modes: [select],
    });
    draw.start();
    draw.setMode("select");
    draw.on("change", (ids) => featureId !== undefined && ids.includes(featureId) && applyDrawChange());
    // The end of a drag is one undo step (issue #716): a midpoint drag inserts the point when it
    // starts, the insertion and the move are one step
    draw.on(
      "finish",
      (id, { action }) => id === featureId && !(action === "insertMidpoint" && pressed) && onchange(points, true),
    );
    syncDraw(toCoordinates(points));
    return () => draw?.stop();
  });

  /** A tap (not a drag) selects the point under it, else extends the path */
  let pressed: { x: number; y: number } | undefined;
  function onpointerup(event: PointerEvent) {
    const start = pressed;
    pressed = undefined;
    if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return;
    const { left, top, width, height } = element.getBoundingClientRect();
    const at = { x: (event.clientX - left) / width, y: (event.clientY - top) / height };
    const distance = (p: { x: number; y: number }) => Math.hypot((p.x - at.x) * width, (p.y - at.y) * height);
    const hit = event.pointerType === "touch" ? 24 : 14;
    let nearest = -1;
    points.forEach((point, index) => {
      if (distance(point) < hit && (nearest < 0 || distance(point) < distance(points[nearest]!))) nearest = index;
    });
    if (nearest >= 0) selectedPoint = nearest;
    else if (!midPoints.some((p) => distance(p) < hit)) {
      selectedPoint = points.length;
      onchange([...points, { x: clamp(at.x), y: clamp(at.y), marker: "", dottedAfter: false }], true);
    }
  }
</script>

<div
  bind:this={element}
  class="absolute inset-0 cursor-crosshair touch-none"
  role="application"
  aria-label="Tap to add route points, drag a point to move it, drag a midpoint to insert one"
  onpointerdown={(event) => (pressed = { x: event.clientX, y: event.clientY })}
  {onpointerup}
>
  <svg class="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
    {#each midPoints as point, index (index)}
      <circle
        cx="{point.x * 100}%"
        cy="{point.y * 100}%"
        r={EDIT_HANDLES.midPointRadius / zoom}
        fill={EDIT_HANDLES.midPointColor}
        stroke={EDIT_HANDLES.outlineColor}
        stroke-width={EDIT_HANDLES.outlineWidth / zoom}
      />
    {/each}
    {#each points as point, index (index)}
      {@const selected = index === selectedPoint}
      <circle
        cx="{point.x * 100}%"
        cy="{point.y * 100}%"
        r={(selected ? EDIT_HANDLES.selectedRadius : EDIT_HANDLES.nodeRadius) / zoom}
        fill={selected ? EDIT_HANDLES.selectedColor : EDIT_HANDLES.nodeColor}
        stroke={EDIT_HANDLES.outlineColor}
        stroke-width={EDIT_HANDLES.outlineWidth / zoom}
      />
    {/each}
  </svg>
</div>
