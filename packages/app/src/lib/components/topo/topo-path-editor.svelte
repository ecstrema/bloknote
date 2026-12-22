<script lang="ts">
  import { EDIT_HANDLES as H } from "#components/edit-handles.js";
  import { pointInPolygon, type LassoPoint } from "#components/location-map/lasso.js";
  import type { RouteOverlayPath, RoutePoint } from "./topo-helpers.js";

  /**
   * Editing of all the paths of an image at once (issue #725). Only points are selected, from any
   * path: drag a point to move the selection, shift-click a point to toggle it, click a path to
   * select its points, Shift+drag on empty space to select points with a lasso at any zoom
   * (issue #763: a plain drag never lassos), drag a midpoint or a "+" past an end to insert a
   * point. Each gesture ends with `onsave`, which receives the new points of every changed path.
   */
  let {
    paths,
    zoom,
    selection = $bindable([]),
    placing = false,
    highlightedSlug,
    onpathenter,
    onpathleave,
    onsave,
    onemptytap,
    onpathclick,
  }: {
    paths: RouteOverlayPath[];
    /** The zoom of the viewer, so the handles keep their size on screen */
    zoom: number;
    /** Selected points, as `slug#index` */
    selection?: string[];
    /** An empty tap places a point: it is handled even when zoomed, instead of panning */
    placing?: boolean;
    highlightedSlug?: string;
    onpathenter?: (slug: string) => void;
    onpathleave?: () => void;
    onsave: (changes: Record<string, RoutePoint[]>) => void;
    onemptytap?: (at: { x: number; y: number }) => void;
    /** A tapped path opens the page of its route (issue #746): only on a plain tap, a Shift+tap
     * adds the path to the selection instead */
    onpathclick?: (slug: string) => void;
  } = $props();

  type Gesture =
    | { kind: "move"; from: LassoPoint; base: Record<string, RoutePoint[]>; moved: boolean; tapped?: string }
    | { kind: "lasso"; points: LassoPoint[]; clientX: number; clientY: number; add: boolean };

  let element: HTMLDivElement;
  let width = $state(0);
  let height = $state(0);
  let draft = $state.raw<Record<string, RoutePoint[]>>({});
  let gesture = $state.raw<Gesture>();
  /** Start of a plain pointerdown on empty space, to unselect on a tap (issue #766) */
  let unselectFrom: { x: number; y: number } | undefined;

  const key = (slug: string, index: number) => `${slug}#${index}`;
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const selected = $derived(new Set(selection));
  const shown = $derived(paths.map((path) => (draft[path.slug] ? { ...path, points: draft[path.slug]! } : path)));
  /** The paths with a selected point get their midpoints and "+" handles */
  const active = $derived(shown.filter((path) => path.points.some((_, i) => selected.has(key(path.slug, i)))));

  /** A "+" handle 28 screen pixels past an end of the path, away from its neighbor point (issue
   * #724): a lone point gets a single one above it, routes going up */
  function endHandle(end: RoutePoint, neighbor: RoutePoint | undefined) {
    const dx = neighbor ? (end.x - neighbor.x) * width : 0;
    const dy = neighbor ? (end.y - neighbor.y) * height : -1;
    const step = 28 / zoom / (Math.hypot(dx, dy) || 1);
    return { x: clamp(end.x + (dx * step) / width), y: clamp(end.y + (dy * step) / height) };
  }

  /** The insertion handles of a path: its midpoints, then a "+" past each end */
  function handles({ points }: RouteOverlayPath) {
    const mids = points.slice(1).map((point, i) => ({
      index: i + 1,
      x: (point.x + points[i]!.x) / 2,
      y: (point.y + points[i]!.y) / 2,
      plus: false,
    }));
    const ends = !width
      ? []
      : points.length === 1
        ? [{ index: 1, ...endHandle(points[0]!, undefined), plus: true }]
        : [
            { index: 0, ...endHandle(points[0]!, points[1]), plus: true },
            { index: points.length, ...endHandle(points.at(-1)!, points.at(-2)), plus: true },
          ];
    return [...mids, ...ends];
  }

  function position(event: PointerEvent): LassoPoint {
    const bounds = element.getBoundingClientRect();
    return {
      x: clamp((event.clientX - bounds.left) / bounds.width),
      y: clamp((event.clientY - bounds.top) / bounds.height),
    };
  }

  const pointsOf = (slug: string) => shown.find((path) => path.slug === slug)?.points ?? [];
  const keysOf = (slug: string) => pointsOf(slug).map((_, i) => key(slug, i));
  const union = (keys: string[]) => [...new Set([...selection, ...keys])];

  /** Ctrl/Cmd+A selects every node of every shown path (issue #767), except while typing in a
   * field of the dialog (the name inputs, the tag filters) where the browser default applies */
  function selectAll(event: KeyboardEvent) {
    if (!(event.ctrlKey || event.metaKey) || event.key !== "a") return;
    const target = event.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable]")) return;
    event.preventDefault();
    selection = shown.flatMap((path) => keysOf(path.slug));
  }

  /** Moves the whole selection; a tap without a move on a selected point selects it alone */
  function startMove(from: LassoPoint, moved: boolean, tapped?: string) {
    const slugs = new Set(selection.map((k) => k.slice(0, k.lastIndexOf("#"))));
    const base = Object.fromEntries([...slugs].map((slug) => [slug, pointsOf(slug)]));
    gesture = { kind: "move", from, moved, tapped, base };
  }

  function onpointerdown(event: PointerEvent) {
    if (event.button !== 0) return;
    const target = (event.target as Element).closest<SVGElement>("[data-handle]");
    const at = position(event);
    const slug = target?.dataset.slug ?? "";
    const index = Number(target?.dataset.index);
    const handle = target?.dataset.handle;
    if (handle === "point") {
      const k = key(slug, index);
      if (event.shiftKey) selection = selected.has(k) ? selection.filter((s) => s !== k) : [...selection, k];
      else {
        const wasSelected = selected.has(k);
        if (!wasSelected) selection = [k];
        startMove(at, false, wasSelected ? k : undefined);
      }
    } else if (handle === "insert") {
      const points = pointsOf(slug);
      const point = { x: Number(target!.dataset.x), y: Number(target!.dataset.y), marker: "", dottedAfter: false };
      if (index > 0 && index < points.length) point.dottedAfter = points[index - 1]!.dottedAfter;
      draft = { [slug]: [...points.slice(0, index), point, ...points.slice(index)] };
      selection = [key(slug, index)];
      startMove(at, true);
    } else if (handle === "line") {
      selection = event.shiftKey ? union(keysOf(slug)) : keysOf(slug);
      if (!event.shiftKey) onpathclick?.(slug);
    } else if (event.shiftKey || placing) {
      // The lasso is Shift+drag at any zoom (issue #763): a plain drag must not select, it pans
      // when zoomed and does nothing otherwise
      gesture = { kind: "lasso", points: [at], clientX: event.clientX, clientY: event.clientY, add: event.shiftKey };
    } else {
      // A plain tap on empty space unselects the nodes (issue #766), but only as a tap: the
      // gesture is not captured, so a drag pans when zoomed and must not clear the selection
      unselectFrom = { x: event.clientX, y: event.clientY };
      return;
    }
    // Handled here: the viewer does not pan
    event.stopPropagation();
    event.preventDefault();
    element.setPointerCapture(event.pointerId);
  }

  function onpointermove(event: PointerEvent) {
    const at = position(event);
    if (gesture?.kind === "lasso") gesture = { ...gesture, points: [...gesture.points, at] };
    else if (gesture?.kind === "move") {
      const { from, base } = gesture;
      const [dx, dy] = [at.x - from.x, at.y - from.y];
      draft = Object.fromEntries(
        Object.entries(base).map(([slug, points]) => [
          slug,
          points.map((p, i) => (selected.has(key(slug, i)) ? { ...p, x: clamp(p.x + dx), y: clamp(p.y + dy) } : p)),
        ]),
      );
      gesture.moved = true;
    }
  }

  function onpointerup(event: PointerEvent) {
    const done = gesture;
    gesture = undefined;
    if (unselectFrom) {
      // A tap without a drag on empty space clears the selection (issue #766)
      if (Math.hypot(event.clientX - unselectFrom.x, event.clientY - unselectFrom.y) < 5) selection = [];
      unselectFrom = undefined;
    }
    if (done?.kind === "move" && done.moved) onsave(draft);
    else if (done?.kind === "move" && done.tapped) selection = [done.tapped];
    else if (done?.kind === "lasso") {
      if (Math.hypot(event.clientX - done.clientX, event.clientY - done.clientY) < 5) {
        if (!done.add) selection = [];
        onemptytap?.(position(event));
      } else {
        const inside = shown.flatMap((path) =>
          path.points.flatMap((point, i) => (pointInPolygon(point, done.points) ? [key(path.slug, i)] : [])),
        );
        selection = done.add ? union(inside) : inside;
      }
    }
    draft = {};
  }

  /** The white outline, the colored line and the wider transparent hit line of each segment */
  const strokes = [
    ["white", 4],
    ["color", 2],
    ["transparent", 14],
  ] as const;
</script>

<!-- The editor is only mounted on the open editable image, so the window listener is scoped to it -->
<svelte:window onkeydown={selectAll} />

<div
  bind:this={element}
  bind:clientWidth={width}
  bind:clientHeight={height}
  class="absolute inset-0 touch-none"
  class:cursor-grabbing={gesture?.kind === "move"}
  class:cursor-crosshair={placing || gesture?.kind === "lasso"}
  role="application"
  aria-label="Route paths: drag points to move them, drag on the image to select points"
  {onpointerdown}
  {onpointermove}
  {onpointerup}
  onpointercancel={() => ((gesture = undefined), (draft = {}))}
>
  <svg class="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
    {#each shown as path (path.slug)}
      {@const highlighted = highlightedSlug === path.slug}
      <!-- The route of the open page is highlighted by default (issue #746), until another route
           is hovered: the hovered one takes the highlight instead -->
      {@const emphasized = highlighted || (!highlightedSlug && path.active)}
      {@const color = emphasized ? "#facc15" : (path.color ?? "#2563eb")}
      <g opacity={highlightedSlug && !highlighted ? 0.35 : 1}>
        {#each path.points.slice(1) as point, i (i)}
          {@const from = path.points[i]!}
          {#each strokes as [stroke, size] (stroke)}
            {@const hit = stroke === "transparent"}
            <!-- svelte-ignore a11y_no_static_element_interactions: the hover only highlights the route pill -->
            <line
              x1="{from.x * 100}%"
              y1="{from.y * 100}%"
              x2="{point.x * 100}%"
              y2="{point.y * 100}%"
              stroke={stroke === "color" ? color : stroke}
              stroke-width={(emphasized && !hit ? size * 1.5 : size) / zoom}
              stroke-dasharray={from.dottedAfter && !hit ? `${6 / zoom} ${4 / zoom}` : undefined}
              data-handle={hit ? "line" : undefined}
              data-slug={path.slug}
              class={hit ? "cursor-pointer" : "pointer-events-none"}
              onpointerenter={hit ? () => onpathenter?.(path.slug) : undefined}
              onpointerleave={hit ? () => onpathleave?.() : undefined}
            />
          {/each}
        {/each}
      </g>
    {/each}
    {#each active as path (path.slug)}
      {#each handles(path) as handle (`${handle.index}-${handle.plus}`)}
        <!-- Nested svg: placed in percents, drawn in screen pixels so the "+" stays crisp -->
        <svg x="{handle.x * 100}%" y="{handle.y * 100}%" class="overflow-visible">
          <g
            transform="scale({1 / zoom})"
            class="cursor-copy"
            data-handle="insert"
            data-slug={path.slug}
            data-index={handle.index}
            data-x={handle.x}
            data-y={handle.y}
          >
            <circle r={handle.plus ? 10 : 9} fill="transparent" />
            <circle
              r={handle.plus ? 8 : H.midPointRadius}
              fill={handle.plus ? H.outlineColor : H.midPointColor}
              stroke={handle.plus ? H.midPointColor : H.outlineColor}
              stroke-width={H.outlineWidth}
            />
            {#if handle.plus}
              <path d="M-4 0H4M0-4V4" stroke={H.midPointColor} stroke-width="2" stroke-linecap="round" />
            {/if}
          </g>
        </svg>
      {/each}
    {/each}
    {#each shown as path (path.slug)}
      {#each path.points as point, i (i)}
        {@const isSelected = selected.has(key(path.slug, i))}
        <svg x="{point.x * 100}%" y="{point.y * 100}%" class="overflow-visible">
          <g transform="scale({1 / zoom})" class="cursor-grab" data-handle="point" data-slug={path.slug} data-index={i}>
            <circle r="10" fill="transparent" />
            <circle
              r={isSelected ? H.selectedRadius : H.nodeRadius}
              fill={isSelected ? H.selectedColor : H.nodeColor}
              stroke={H.outlineColor}
              stroke-width={H.outlineWidth}
            />
          </g>
        </svg>
      {/each}
    {/each}
    {#if gesture?.kind === "lasso" && gesture.points.length > 1}
      <svg viewBox="0 0 1 1" preserveAspectRatio="none" class="pointer-events-none">
        <polygon
          points={gesture.points.map((p) => `${p.x},${p.y}`).join(" ")}
          fill="rgb(37 99 235 / 0.1)"
          stroke={H.selectedColor}
          stroke-width="1.5"
          stroke-dasharray="4 3"
          vector-effect="non-scaling-stroke"
        />
      </svg>
    {/if}
  </svg>
</div>
