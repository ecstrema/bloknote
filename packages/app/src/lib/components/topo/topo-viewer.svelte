<script lang="ts">
  import { resolve } from "$app/paths";
  import { goto } from "$app/navigation";
  import HolyGrade from "#components/grade/holy-grade.svelte";
  import { Button } from "#components/ui/button/index.js";
  import * as Dialog from "#components/ui/dialog/index.js";
  import { Select } from "#components/ui/select/index.js";
  import { getAppState } from "#lib/data/app-state.js";
  import type { Key } from "osm-api";
  import {
    findMatchingImageTag,
    findNextImageTagKey,
    formatPath,
    isGoogleImageUrl,
    parsePath,
    type CommonsImage,
    type ResolvedImage,
    type RouteOverlayPath,
    type RoutePoint,
    type TreeRouteInfo,
    topoPathColor,
  } from "./topo-helpers.js";
  import TopoOverlay from "./topo-overlay.svelte";
  import TopoPathEditor from "./topo-path-editor.svelte";

  let {
    image = $bindable<CommonsImage | undefined>(undefined),
    imageData,
    ratio = $bindable<number | undefined>(undefined),
    featureSlug,
    featureName,
    canRemoveOwnImage = false,
    treeRoutes = [],
    images = [],
    onaddimage,
    thumbSrc,
    pathsFor,
  }: {
    image: CommonsImage | undefined;
    imageData: ResolvedImage | undefined;
    ratio?: number;
    featureSlug: string;
    featureName: string;
    canRemoveOwnImage?: boolean;
    treeRoutes: TreeRouteInfo[];
    /** All the images of the feature, for the prev/next navigation (issue #167) */
    images?: CommonsImage[];
    /** Opens the add-image dialog: the last item of the navigation is "Add image" (issue #167) */
    onaddimage?: () => void;
    /** Resolves the full-size src of an image, for the carousel thumbnails (issue #446) */
    thumbSrc?: (image: CommonsImage) => string | undefined;
    /** Resolves the traces (route paths) of any image: drawn on the expanded image and on the
     * carousel thumbnails alike, so the two always agree (issue #685) */
    pathsFor?: (image: CommonsImage) => RouteOverlayPath[];
  } = $props();

  const appState = getAppState();

  let editingRouteSlug = $state<string>();
  let draftPoints = $state<RoutePoint[]>([]);
  let selectedPoint = $state<number>();
  /** Undo and redo of the path being drawn (issue #716): every edit, markers and dotted included */
  let undoStack = $state.raw<RoutePoint[][]>([]);
  let redoStack = $state.raw<RoutePoint[][]>([]);
  /** The points of the last undo step: a drag only becomes one when it ends */
  let committedPoints: RoutePoint[] = [];
  let editError = $state("");
  let hoveredRouteSlug = $state<string>();
  let showAddPlaceholder = $state(false);
  /** Aspect ratios of the carousel thumbnails, to align their traces overlay (issue #685) */
  let thumbRatios = $state<Record<string, number>>({});

  /** Zoom and pan of the image, like the map (issue #167) */
  let zoom = $state(1);
  let pan = $state({ x: 0, y: 0 });
  let panningFrom = $state<{
    x: number;
    y: number;
    panX: number;
    panY: number;
    limitX: number;
    limitY: number;
  }>();

  const isOpen = $derived(Boolean(image));
  const editingRoute = $derived(
    treeRoutes.find((r) => r.slug === editingRouteSlug),
  );

  function resetEditing() {
    editingRouteSlug = undefined;
    draftPoints = [];
    selectedPoint = undefined;
    undoStack = [];
    redoStack = [];
    editError = "";
    hoveredRouteSlug = undefined;
  }

  // The zoom and pan reset when another image is opened (issue #167)
  $effect(() => {
    void image?.normalizedTitle;
    resetView();
    showAddPlaceholder = false;
  });

  function resetView() {
    zoom = 1;
    pan = { x: 0, y: 0 };
    panningFrom = undefined;
  }

  function onWheelZoom(event: WheelEvent) {
    event.preventDefault();
    const delta =
      event.deltaY *
      (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1);
    zoom = Math.min(6, Math.max(1, zoom * Math.exp(-delta * 0.0015)));
    if (zoom === 1) pan = { x: 0, y: 0 };
  }

  function startPan(event: PointerEvent) {
    if (editingRouteSlug || zoom === 1 || event.button !== 0) return;
    event.preventDefault();
    const viewport = (
      event.currentTarget as HTMLElement
    ).parentElement?.getBoundingClientRect();
    const target = event.currentTarget as HTMLElement;
    const limitX = ((viewport?.width ?? target.clientWidth) * (zoom - 1)) / 2;
    const limitY = ((viewport?.height ?? target.clientHeight) * (zoom - 1)) / 2;
    panningFrom = {
      x: event.clientX,
      y: event.clientY,
      panX: pan.x,
      panY: pan.y,
      limitX,
      limitY,
    };
    target.setPointerCapture(event.pointerId);
  }

  function movePan(event: PointerEvent) {
    if (!panningFrom) return;
    pan = {
      x: Math.max(
        -panningFrom.limitX,
        Math.min(
          panningFrom.limitX,
          panningFrom.panX + event.clientX - panningFrom.x,
        ),
      ),
      y: Math.max(
        -panningFrom.limitY,
        Math.min(
          panningFrom.limitY,
          panningFrom.panY + event.clientY - panningFrom.y,
        ),
      ),
    };
  }

  function endPan() {
    panningFrom = undefined;
  }

  function stepImage(delta: number) {
    if (!image || images.length === 0) return;
    if (showAddPlaceholder) {
      if (delta < 0) showAddPlaceholder = false;
      return;
    }
    const index = images.findIndex(
      (img) => img.normalizedTitle === image!.normalizedTitle,
    );
    const next = index + delta;
    if (next >= images.length) {
      showAddPlaceholder = true;
      return;
    }
    if (next < 0 || images[next]!.normalizedTitle === image.normalizedTitle)
      return;
    image = images[next]!;
    resetEditing();
  }

  /** Selects an image from the carousel (issue #446) */
  function selectImage(candidate: CommonsImage) {
    if (!image || candidate.normalizedTitle === image.normalizedTitle) return;
    image = candidate;
    showAddPlaceholder = false;
    resetEditing();
  }

  /** Smaller variant of a Commons image URL, so the carousel does not download full-size files (issue #446) */
  function thumbUrl(src: string): string {
    return src.startsWith(
      "https://commons.wikimedia.org/wiki/Special:FilePath/",
    )
      ? `${src.split("?")[0]}?width=320`
      : src;
  }

  /** Arrow keys navigate the images while the viewer is open (issue #446) */
  function onViewerKeydown(event: KeyboardEvent) {
    // Ctrl/Cmd+Z undoes and Ctrl/Cmd+Shift+Z or Ctrl+Y redoes the path being drawn (issue #716)
    if (editingRouteSlug && (event.ctrlKey || event.metaKey)) {
      const key = event.key.toLowerCase();
      if (key === "z" || key === "y") {
        event.preventDefault();
        if (key === "y" || event.shiftKey) redo();
        else undo();
      }
    }
    if (!isOpen || editingRouteSlug) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      stepImage(-1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      stepImage(1);
    }
  }

  // Invalid images (issue #639): Google links can never render here, and any image that fails to
  // load is flagged as unreachable instead of disappearing silently.
  let imageLoadFailed = $state(false);
  $effect(() => {
    void imageData?.src;
    imageLoadFailed = false;
  });
  const invalidImage = $derived(
    image &&
      (imageLoadFailed || (!image.drawable && isGoogleImageUrl(image.title)))
      ? { google: !imageLoadFailed && isGoogleImageUrl(image.title) }
      : undefined,
  );

  /** Navigates to the page of a clicked path in the background, keeping the viewer open (issue #167) */
  function openRoutePage(slug: string) {
    if (editingRouteSlug || slug === featureSlug) return;
    void goto(resolve("/world/[...slug]", { slug }));
  }

  function startEditingRoute(
    routeSlug: string,
    initialPoint?: { x: number; y: number },
  ) {
    if (!image || !appState.osmUser.loggedIn) return;
    if (!image.drawable) {
      editError =
        "This image comes from the `image` tag. Paths can only be drawn on Wikimedia Commons images so their association can be stored safely in OpenStreetMap.";
      return;
    }
    const route = treeRoutes.find((r) => r.slug === routeSlug);
    if (!route) return;
    const match = findMatchingImageTag(route.feature.tags, image.title);
    const existing = match
      ? parsePath(route.feature.tags?.[match.pathKey])
      : [];
    editingRouteSlug = routeSlug;
    draftPoints = initialPoint
      ? existing.length === 0
        ? [{ ...initialPoint, marker: "", dottedAfter: false }]
        : [...existing, { ...initialPoint, marker: "", dottedAfter: false }]
      : existing;
    committedPoints = draftPoints;
    undoStack = [];
    redoStack = [];
    selectedPoint = draftPoints.length > 0 ? draftPoints.length - 1 : undefined;
    editError = "";
  }

  function saveEdit() {
    if (!image || !editingRouteSlug) return;
    const route = treeRoutes.find((r) => r.slug === editingRouteSlug);
    if (!route) return;

    const value = formatPath(draftPoints);
    if (value.length > 255) {
      editError = "The path exceeds the 255-character OSM tag limit.";
      return;
    }

    const match = findMatchingImageTag(route.feature.tags, image.title);
    if (match) {
      appState.setTag(
        editingRouteSlug,
        match.pathKey as Key,
        value || undefined,
      );
    } else if (value) {
      const nextKey = findNextImageTagKey(route.feature.tags);
      appState.setTag(editingRouteSlug, nextKey, image.title);
      appState.setTag(editingRouteSlug, `${nextKey}:path` as Key, value);
    }
    resetEditing();
  }

  function removeOwnImage() {
    if (!image || !canRemoveOwnImage) return;
    appState.deleteTag(featureSlug, image.key as Key);
    appState.deleteTag(featureSlug, image.pathKey as Key);
    image = undefined;
    resetEditing();
  }

  function eventPosition(
    clientX: number,
    clientY: number,
    target: HTMLElement,
  ) {
    const bounds = target.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width)),
      y: Math.max(0, Math.min(1, (clientY - bounds.top) / bounds.height)),
    };
  }

  function setPoints(next: RoutePoint[], commit = true) {
    if (commit && next !== committedPoints) {
      undoStack = [...undoStack, committedPoints];
      redoStack = [];
      committedPoints = next;
    }
    draftPoints = next;
  }

  function restorePoints(points: RoutePoint[]) {
    draftPoints = committedPoints = points;
    if (selectedPoint !== undefined && selectedPoint >= points.length) {
      selectedPoint = points.length > 0 ? points.length - 1 : undefined;
    }
  }

  function undo() {
    if (undoStack.length === 0) return;
    redoStack = [draftPoints, ...redoStack];
    restorePoints(undoStack.at(-1)!);
    undoStack = undoStack.slice(0, -1);
  }

  function redo() {
    if (redoStack.length === 0) return;
    undoStack = [...undoStack, draftPoints];
    restorePoints(redoStack[0]!);
    redoStack = redoStack.slice(1);
  }

  /** A node pressed outside the editing mode starts editing its route and is dragged right away,
   * without a first click to select the route (issue #724) */
  let nodeDrag = $state<{ index: number; moved: boolean }>();

  function startNodeDrag(event: PointerEvent): boolean {
    if (editingRouteSlug || !appState.osmUser.loggedIn || !image?.drawable || event.button !== 0) return false;
    const target = event.currentTarget as HTMLElement;
    const at = eventPosition(event.clientX, event.clientY, target);
    const { width, height } = target.getBoundingClientRect();
    let nearest: { slug: string; index: number; distance: number } | undefined;
    for (const path of imagePaths) {
      for (const [index, point] of path.points.entries()) {
        const distance = Math.hypot((point.x - at.x) * width, (point.y - at.y) * height);
        if (distance < (event.pointerType === "touch" ? 24 : 14) && (!nearest || distance < nearest.distance)) {
          nearest = { slug: path.slug, index, distance };
        }
      }
    }
    if (!nearest) return false;
    startEditingRoute(nearest.slug);
    if (editingRouteSlug !== nearest.slug) return false;
    event.preventDefault();
    selectedPoint = nearest.index;
    nodeDrag = { index: nearest.index, moved: false };
    target.setPointerCapture(event.pointerId);
    return true;
  }

  function moveNode(event: PointerEvent) {
    const drag = nodeDrag!;
    const position = eventPosition(event.clientX, event.clientY, event.currentTarget as HTMLElement);
    drag.moved = true;
    setPoints(
      draftPoints.map((point, index) => (index === drag.index ? { ...point, ...position } : point)),
      false,
    );
  }

  function endNodeDrag() {
    if (nodeDrag?.moved) setPoints(draftPoints, true);
    nodeDrag = undefined;
  }

  function handleImageDrop(event: DragEvent) {
    if (!appState.osmUser.loggedIn) return;
    event.preventDefault();
    const routeSlug = event.dataTransfer?.getData("text/plain");
    if (!routeSlug || !treeRoutes.some((r) => r.slug === routeSlug)) return;
    if (!image?.drawable) {
      editError =
        "Drawing needs a wikimedia_commons image; the bare image tag cannot store route paths.";
      return;
    }
    const pos = eventPosition(
      event.clientX,
      event.clientY,
      event.currentTarget as HTMLElement,
    );
    startEditingRoute(routeSlug, pos);
  }

  function setSelectedMarker(event: Event) {
    if (selectedPoint === undefined) return;
    const marker = (event.currentTarget as HTMLSelectElement).value;
    setPoints(draftPoints.map((point, index) =>
      index === selectedPoint ? { ...point, marker } : point,
    ));
  }

  function toggleSelectedDotted() {
    if (selectedPoint === undefined) return;
    setPoints(
      draftPoints.map((point, index) =>
        index === selectedPoint
          ? { ...point, dottedAfter: !point.dottedAfter }
          : point,
      ),
    );
  }

  function removeSelectedPoint() {
    if (selectedPoint === undefined) return;
    setPoints(draftPoints.filter((_, index) => index !== selectedPoint));
    selectedPoint =
      draftPoints.length > 0
        ? Math.min(selectedPoint, draftPoints.length - 1)
        : undefined;
  }

  function stepPoint(delta: number) {
    if (draftPoints.length === 0) return;
    selectedPoint =
      selectedPoint === undefined
        ? 0
        : (selectedPoint + delta + draftPoints.length) % draftPoints.length;
  }

  /** The traces of the displayed image, resolved with the same `pathsFor` as the thumbnails */
  const imagePaths = $derived(image ? (pathsFor?.(image) ?? []) : []);

  const displayedPaths = $derived.by((): RouteOverlayPath[] => {
    if (!ratio) return [];
    // The other routes keep their active flag: the path of the current route is highlighted
    // with the map color scheme while the viewer is open (issue #167)
    const base = imagePaths.filter((p) => p.slug !== editingRouteSlug);
    if (editingRouteSlug) {
      base.push({
        slug: editingRouteSlug,
        label: editingRoute?.name ?? "",
        points: draftPoints,
        active: true,
        editing: true,
        color:
          imagePaths.find((path) => path.slug === editingRouteSlug)?.color ??
          topoPathColor(editingRouteSlug),
      });
    }
    return base;
  });

  const isSelectedDotted = $derived(
    selectedPoint !== undefined &&
      Boolean(draftPoints[selectedPoint]?.dottedAfter),
  );
  const imageIndex = $derived(
    image
      ? images.findIndex(
          (candidate) => candidate.normalizedTitle === image!.normalizedTitle,
        )
      : -1,
  );

  function selectPath(slug: string) {
    if (appState.osmUser.loggedIn) startEditingRoute(slug);
    else openRoutePage(slug);
  }
</script>

<svelte:window onkeydown={onViewerKeydown} />

<Dialog.Root
  open={isOpen}
  onOpenChange={(next) => {
    if (!next) {
      image = undefined;
      resetEditing();
      showAddPlaceholder = false;
    }
  }}
>
  <Dialog.Content
    class="flex max-h-[92vh] w-[95vw] max-w-5xl flex-col gap-3 overflow-y-auto p-3 sm:max-w-5xl sm:p-4"
  >
    <Dialog.Header>
      <div class="flex items-center gap-2 pe-8">
        {#if images.length > 0 || onaddimage}
          <div class="flex items-center gap-1">
            <Button
              size="icon-sm"
              variant="outline"
              title="Previous image"
              disabled={!image || (!showAddPlaceholder && imageIndex <= 0)}
              onclick={() => stepImage(-1)}
            >
              <span class="icon-[lucide--chevron-left] shrink-0 size-4"></span>
            </Button>
            <Button
              size="icon-sm"
              variant="outline"
              title="Next image"
              disabled={!image || showAddPlaceholder || imageIndex < 0}
              onclick={() => stepImage(1)}
            >
              <span class="icon-[lucide--chevron-right] shrink-0 size-4"></span>
            </Button>
            {#if onaddimage}
              <Button
                size="icon-sm"
                variant="outline"
                title="Add image"
                aria-label="Add image"
                onclick={() => (showAddPlaceholder = true)}
              >
                <span class="icon-[lucide--image-plus] shrink-0 size-4"></span>
              </Button>
            {/if}
            {#if images.length > 0}
              <!-- Make the images of this place available offline (issue #579): opens the
                   downloads section of the About page with this place preselected -->
              <Button
                size="icon-sm"
                variant="outline"
                title="Make images available offline"
                aria-label="Make images available offline"
                onclick={() =>
                  void goto(
                    `${resolve("/about")}?images=${encodeURIComponent(featureSlug)}`,
                  )}
              >
                <span class="icon-[lucide--hard-drive-download] shrink-0 size-4"
                ></span>
              </Button>
            {/if}
          </div>
        {/if}
        <Dialog.Title>
          {showAddPlaceholder ? "Add image" : featureName || "Image"}
        </Dialog.Title>
      </div>
    </Dialog.Header>

    {#if !showAddPlaceholder && image && imageData && appState.osmUser.loggedIn && editingRouteSlug}
      <!-- The route editing toolbar sits at the top, centered: right under the top bar on mobile
           and above the image on desktop (issue #685) -->
      <div
        class="flex flex-wrap items-center justify-center gap-1.5 rounded-md border bg-muted/30 p-2"
      >
        <Button size="sm" onclick={saveEdit}>
          <span class="icon-[lucide--check] shrink-0 size-4"></span> Save path
        </Button>
        <Button
          size="sm"
          variant="outline"
          onclick={undo}
          disabled={undoStack.length === 0}
        >
          <span class="icon-[lucide--undo-2] shrink-0 size-4"></span> Undo
        </Button>
        <Button
          size="sm"
          variant="outline"
          onclick={redo}
          disabled={redoStack.length === 0}
        >
          <span class="icon-[lucide--redo-2] shrink-0 size-4"></span> Redo
        </Button>
        <Button
          size="icon-sm"
          variant="outline"
          title="Previous point"
          onclick={() => stepPoint(-1)}
          disabled={draftPoints.length < 2}
        >
          <span class="icon-[lucide--chevron-left] shrink-0 size-4"></span>
        </Button>
        <Button
          size="icon-sm"
          variant="outline"
          title="Next point"
          onclick={() => stepPoint(1)}
          disabled={draftPoints.length < 2}
        >
          <span class="icon-[lucide--chevron-right] shrink-0 size-4"></span>
        </Button>
        <Button
          size="sm"
          variant="outline"
          onclick={removeSelectedPoint}
          disabled={selectedPoint === undefined}
        >
          <span class="icon-[lucide--trash-2] shrink-0 size-4"></span> Remove point
        </Button>
        <Select
          class="h-8 w-auto px-2 text-xs"
          value={selectedPoint === undefined
            ? ""
            : draftPoints[selectedPoint]?.marker}
          onchange={setSelectedMarker}
          disabled={selectedPoint === undefined}
          aria-label="Point marker"
        >
          <option value="">No marker</option>
          <!-- Bolts (B) and anchors (A) are implied: they are not offered anymore (issue #167) -->
          <option value="P">Piton</option>
          <option value="S">Fixed sling</option>
          <option value="U">Unfinished</option>
        </Select>
        <Button
          size="sm"
          variant={isSelectedDotted ? "secondary" : "outline"}
          disabled={selectedPoint === undefined ||
            selectedPoint === draftPoints.length - 1}
          onclick={toggleSelectedDotted}
        >
          Dotted
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          title="Cancel"
          onclick={resetEditing}
        >
          <span class="icon-[lucide--x] shrink-0 size-4"></span>
        </Button>
      </div>
      {#if editError}
        <p class="text-sm text-destructive">{editError}</p>
      {/if}
    {/if}

    {#if showAddPlaceholder}
      <div
        class="flex min-h-80 flex-col items-center justify-center gap-3 rounded-md border border-dashed bg-muted/30 p-6 text-center"
      >
        <span
          class="icon-[lucide--image-plus] size-10 text-muted-foreground"
          aria-hidden="true"
        ></span>
        <p class="font-medium">Add another image</p>
        <p class="max-w-md text-sm text-muted-foreground">
          Reuse an image from this area or upload a free-licensed image to
          Wikimedia Commons.
        </p>
        {#if onaddimage}
          <Button onclick={onaddimage}>Continue</Button>
        {/if}
      </div>
    {:else if image && imageData}
      <!-- The image stays on the left, and the routes of the area are listed to the right (issue #685).
           The row stretches so the list column matches the image column height: the list uses all
           the space next to the image and only scrolls when it overflows. -->
      <div class="flex flex-col gap-3 sm:flex-row">
        <div class="flex min-w-0 flex-1 flex-col gap-3">
          <div
            class="relative flex w-full items-center justify-center overflow-hidden rounded-md bg-muted/40"
            ondragover={(e) => {
              if (appState.osmUser.loggedIn) e.preventDefault();
            }}
            ondrop={handleImageDrop}
            onwheel={onWheelZoom}
            role="region"
            aria-label="Expanded image"
          >
            <div
              class="relative w-full transition-[transform] duration-75"
              class:cursor-grab={!editingRouteSlug && zoom > 1 && !panningFrom}
              class:cursor-grabbing={!!panningFrom}
              style:aspect-ratio={ratio}
              style:max-width={ratio ? `calc(65vh * ${ratio})` : undefined}
              style:transform={`translate(${pan.x}px, ${pan.y}px) scale(${zoom})`}
              role="application"
              aria-label="Image viewport, scroll to zoom, drag to pan"
              onpointerdown={(event) => startNodeDrag(event) || startPan(event)}
              onpointermove={(event) => (nodeDrag ? moveNode(event) : movePan(event))}
              onpointerup={() => (nodeDrag ? endNodeDrag() : endPan())}
              onpointercancel={() => (nodeDrag ? endNodeDrag() : endPan())}
            >
              {#if invalidImage}
                <div
                  class="flex min-h-56 w-full flex-col items-center justify-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-6 text-center text-sm text-amber-800 dark:text-amber-200"
                  role="alert"
                >
                  <span
                    class="icon-[lucide--triangle-alert] size-6"
                    aria-hidden="true"
                  ></span>
                  <p class="font-medium">This image is invalid.</p>
                  <p class="max-w-md text-muted-foreground">
                    {#if invalidImage.google}
                      It is a Google link, which cannot be displayed here.
                      Replace it with a Wikimedia Commons file.
                    {:else}
                      It could not be loaded — it may not exist anymore or is
                      not reachable. Replace it with a Wikimedia Commons file.
                    {/if}
                  </p>
                  {#if imageData.page}
                    <a
                      href={imageData.page}
                      target="_blank"
                      rel="noreferrer"
                      class="text-xs underline underline-offset-2"
                      title="Open the linked page"
                    >
                      Open the linked page
                    </a>
                  {/if}
                </div>
              {:else}
                <!-- Keyed on the src: a new image starts from a blank element instead of stretching
                     the previous image across the whole area while it loads (issue #685) -->
                {#key imageData.src}
                  <img
                    src={imageData.src}
                    alt={featureName}
                    class="block h-full w-full select-none"
                    onload={(event) => {
                      const { naturalWidth, naturalHeight } =
                        event.currentTarget as HTMLImageElement;
                      if (naturalWidth && naturalHeight)
                        ratio = naturalWidth / naturalHeight;
                    }}
                    onerror={() => (imageLoadFailed = true)}
                  />
                {/key}
                {#if ratio}
                  <TopoOverlay
                    {ratio}
                    paths={displayedPaths}
                    onpathclick={selectPath}
                    onpathenter={(slug) => (hoveredRouteSlug = slug)}
                    onpathleave={() => (hoveredRouteSlug = undefined)}
                    highlightedSlug={hoveredRouteSlug}
                  />
                {/if}
                {#if editingRouteSlug && ratio}
                  <TopoPathEditor
                    points={draftPoints}
                    bind:selectedPoint
                    {zoom}
                    onchange={setPoints}
                  />
                {/if}
              {/if}
            </div>
          </div>

          {#if displayedPaths.length > 0 && zoom > 1}
            <div class="text-xs text-muted-foreground">
              <Button size="xs" variant="ghost" onclick={resetView}>
                Reset zoom
              </Button>
            </div>
          {/if}

          {#if appState.osmUser.loggedIn && canRemoveOwnImage}
            <div>
              <Button
                size="sm"
                variant="ghost"
                class="text-destructive hover:text-destructive"
                onclick={removeOwnImage}
              >
                <span class="icon-[lucide--trash-2] shrink-0 size-4"></span> Remove
                image
              </Button>
            </div>
          {/if}
          {#if editError && !editingRouteSlug}
            <p class="text-sm text-destructive">{editError}</p>
          {/if}
        </div>

        {#if appState.osmUser.loggedIn && treeRoutes.length > 0}
          <!-- On desktop the column has no in-flow content: it stretches to the image height and
               the absolutely-positioned wrapper fills it, so a long route list scrolls within the
               image height instead of growing the dialog (issue #638) -->
          <div
            class="flex w-full shrink-0 flex-col gap-1.5 border-t pt-2 sm:relative sm:w-64 sm:border-t-0 sm:border-s sm:pt-0"
          >
            <div class="flex flex-col gap-1.5 sm:absolute sm:inset-0 sm:ps-3">
              <p class="text-xs text-muted-foreground">
                {!editingRouteSlug
                  ? "Drag a point of a path to adjust it, drag a route onto the image to place its start, or tap a route to draw its path:"
                  : draftPoints.length === 0
                    ? `Drawing: ${editingRoute?.name}. Tap on the image to place the start.`
                    : `Drawing: ${editingRoute?.name}. Drag points to adjust; add points with the + at either end or by dragging a midpoint.`}
              </p>
              <!-- On mobile the pills take their full height and the dialog scrolls: a capped box
                   let them spill under the carousel (issue #719). On desktop they scroll within the
                   image height. -->
              <div
                class="flex flex-wrap content-start gap-1.5 sm:min-h-0 sm:flex-1 sm:overflow-y-auto"
                aria-label="Routes of this image"
              >
                {#each treeRoutes as route (route.slug)}
                  {@const isEditing = editingRouteSlug === route.slug}
                  {@const hasPath = imagePaths.some(
                    (p) => p.slug === route.slug && p.points.length > 0,
                  )}
                  {@const pathColor =
                    imagePaths.find((path) => path.slug === route.slug)
                      ?.color ?? topoPathColor(route.slug)}
                  <Button
                    size="xs"
                    variant={isEditing
                      ? "default"
                      : hasPath
                        ? "secondary"
                        : "outline"}
                    draggable={true}
                    ondragstart={(e) => {
                      e.dataTransfer?.setData("text/plain", route.slug);
                    }}
                    onclick={() => startEditingRoute(route.slug)}
                    onmouseenter={() => (hoveredRouteSlug = route.slug)}
                    onmouseleave={() => (hoveredRouteSlug = undefined)}
                    style={`border-color: ${pathColor}`}
                    class={hoveredRouteSlug === route.slug
                      ? "ring-2 ring-ring ring-offset-1"
                      : undefined}
                  >
                    <span>{route.name}</span>
                    {#if route.grade}
                      <HolyGrade
                        grade={route.grade}
                        class="text-xs font-semibold"
                      />
                    {/if}
                  </Button>
                {/each}
              </div>
            </div>
          </div>
        {/if}
      </div>

      {#if images.length > 1 && thumbSrc}
        <!-- Carousel of the images of the feature, so the user sees there are more (issue #446).
             It wraps instead of scrolling: the whole dialog scrolls when space is missing (issue #685) -->
        <div class="flex flex-wrap gap-1.5" aria-label="Images of this feature">
          {#each images as candidate (candidate.normalizedTitle)}
            {@const src = thumbSrc(candidate)}
            {@const active =
              image?.normalizedTitle === candidate.normalizedTitle}
            {@const thumbRatio = thumbRatios[candidate.normalizedTitle]}
            {@const paths = pathsFor ? pathsFor(candidate) : []}
            <button
              type="button"
              title={candidate.normalizedTitle}
              aria-label={candidate.normalizedTitle}
              aria-current={active ? "true" : undefined}
              class={`flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted/40 transition ${active ? "border-primary ring-2 ring-primary" : "hover:border-foreground/40"}`}
              onclick={() => selectImage(candidate)}
            >
              {#if src}
                <!-- Letterboxed so the traces overlay stays aligned with the image (issue #685) -->
                <div class="relative h-full" style:aspect-ratio={thumbRatio}>
                  <img
                    src={thumbUrl(src)}
                    alt=""
                    loading="lazy"
                    class="block h-full w-auto select-none"
                    onload={(e) => {
                      const { naturalWidth, naturalHeight } =
                        e.currentTarget as HTMLImageElement;
                      if (naturalWidth && naturalHeight) {
                        thumbRatios[candidate.normalizedTitle] =
                          naturalWidth / naturalHeight;
                      }
                    }}
                    onerror={(e) =>
                      ((e.currentTarget as HTMLImageElement).style.visibility =
                        "hidden")}
                  />
                  {#if thumbRatio && paths.length > 0}
                    <TopoOverlay ratio={thumbRatio} {paths} compact />
                  {/if}
                </div>
              {/if}
            </button>
          {/each}
          {#if onaddimage}
            <button
              type="button"
              title="Add image"
              aria-label="Add image"
              class="flex h-16 w-16 shrink-0 items-center justify-center rounded-md border border-dashed text-muted-foreground hover:border-foreground/40 hover:text-foreground"
              onclick={() => (showAddPlaceholder = true)}
            >
              <span class="icon-[lucide--image-plus] size-5" aria-hidden="true"
              ></span>
            </button>
          {/if}
        </div>
      {/if}
    {:else}
      <p class="text-sm text-muted-foreground">Loading image…</p>
    {/if}
  </Dialog.Content>
</Dialog.Root>
