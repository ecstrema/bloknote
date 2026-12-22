<script lang="ts">
  import { resolve } from "$app/paths";
  import { goto } from "$app/navigation";
  import HolyGrade from "#components/grade/holy-grade.svelte";
  import { Button } from "#components/ui/button/index.js";
  import * as Dialog from "#components/ui/dialog/index.js";
  import UndoControls from "#components/shell/undo-controls.svelte";
  import { getAppState } from "#lib/data/app-state.js";
  import type { Key } from "osm-api";
  import {
    findMatchingImageTag,
    findNextImageTagKey,
    formatPath,
    isGoogleImageUrl,
    type CommonsImage,
    type ResolvedImage,
    type RouteOverlayPath,
    type RoutePoint,
    type TreeRouteInfo,
    topoPathColor,
  } from "./topo-helpers.js";
  import TopoOverlay from "./topo-overlay.svelte";
  import TopoPathEditor from "./topo-path-editor.svelte";
  import { expandedTopo } from "./expanded-topo.svelte.js";

  let {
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
    showSectorSlug,
  }: {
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
    /** The sector of the current route, when it has one: a button offers its images (issue #746) */
    showSectorSlug?: string;
  } = $props();

  const appState = getAppState();

  /** The expanded image lives in the shared store, so the viewer survives navigating between the
   * pages of the sector and of its routes (issue #746) */
  const image = $derived(expandedTopo.image);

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
  const placingRoute = $derived(treeRoutes.find((r) => r.slug === expandedTopo.placingSlug));

  function resetEditing() {
    expandedTopo.selection = [];
    expandedTopo.placingSlug = undefined;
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
    // Zoom anchored at the cursor (issue #750): the image point under the pointer stays under it,
    // like the map and the usual image viewers. The element is centered in its container, so the
    // pointer offset from the container center is the offset from the transform origin.
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const px = event.clientX - rect.left - rect.width / 2;
    const py = event.clientY - rect.top - rect.height / 2;
    const ux = (px - pan.x) / zoom;
    const uy = (py - pan.y) / zoom;
    zoom = Math.min(6, Math.max(1, zoom * Math.exp(-delta * 0.004)));
    if (zoom === 1) {
      pan = { x: 0, y: 0 };
      return;
    }
    const limitX = (rect.width * (zoom - 1)) / 2;
    const limitY = (rect.height * (zoom - 1)) / 2;
    pan = {
      x: Math.max(-limitX, Math.min(limitX, px - ux * zoom)),
      y: Math.max(-limitY, Math.min(limitY, py - uy * zoom)),
    };
  }

  function startPan(event: PointerEvent) {
    if (zoom === 1 || event.button !== 0) return;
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
    expandedTopo.image = images[next]!;
    resetEditing();
  }

  /** Selects an image from the carousel (issue #446) */
  function selectImage(candidate: CommonsImage) {
    if (!image || candidate.normalizedTitle === image.normalizedTitle) return;
    expandedTopo.image = candidate;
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

  /** Arrow keys navigate the images while the viewer is open (issue #446), Delete removes the
   * selected points (issue #725) */
  function onViewerKeydown(event: KeyboardEvent) {
    if (!isOpen) return;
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
    if ((event.key === "Delete" || event.key === "Backspace") && expandedTopo.selection.length > 0) {
      event.preventDefault();
      removeSelectedPoints();
    } else if (event.key === "ArrowLeft") {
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
    if (slug === featureSlug) return;
    void goto(resolve("/world/[...slug]", { slug }));
  }

  /** The paths of the image are edited in place when logged in (issue #725) */
  const editable = $derived(
    Boolean(appState.osmUser.loggedIn && image?.drawable),
  );

  function canDraw() {
    if (image?.drawable) return true;
    editError =
      "This image comes from the `image` tag. Paths can only be drawn on Wikimedia Commons images so their association can be stored safely in OpenStreetMap.";
    return false;
  }

  /** Saves the paths of several routes as one undo step: the path is saved as soon as a gesture
   * ends, there is no save button anymore (issue #725) */
  function savePaths(changes: Record<string, RoutePoint[]>) {
    if (!image) return;
    const values = Object.entries(changes).map(
      ([slug, points]) => [slug, formatPath(points)] as const,
    );
    if (values.some(([, value]) => value.length > 255)) {
      editError = "The path exceeds the 255-character OSM tag limit.";
      return;
    }
    editError = "";
    appState.undoStack.beginGroup();
    for (const [slug, value] of values) {
      const feature = appState.tree.getReactiveNode(slug)?.feature;
      if (!feature || feature.type === "geographic") continue;
      const tags = feature.tags;
      const match = findMatchingImageTag(tags, image.title);
      if (match?.pathKey) {
        appState.setTag(slug, match.pathKey as Key, value || undefined);
      } else if (value) {
        const nextKey = findNextImageTagKey(tags);
        appState.setTag(slug, nextKey, image.title);
        appState.setTag(slug, `${nextKey}:path` as Key, value);
      }
    }
    appState.undoStack.endGroup();
  }

  const pointsOf = (slug: string) =>
    imagePaths.find((path) => path.slug === slug)?.points ?? [];
  const newPoint = (at: { x: number; y: number }): RoutePoint => ({
    ...at,
    marker: "",
    dottedAfter: false,
  });

  function removeSelectedPoints() {
    const slugs = new Set(expandedTopo.selection.map((k) => k.slice(0, k.lastIndexOf("#"))));
    savePaths(
      Object.fromEntries(
        [...slugs].map((slug) => [
          slug,
          pointsOf(slug).filter((_, i) => !expandedTopo.selection.includes(`${slug}#${i}`)),
        ]),
      ),
    );
    expandedTopo.selection = [];
  }

  /** A route pill selects all the points of its path, or arms the placing of its start */
  function selectRoute(slug: string) {
    if (!canDraw()) return;
    const points = pointsOf(slug);
    expandedTopo.placingSlug =
      points.length > 0 || expandedTopo.placingSlug === slug ? undefined : slug;
    expandedTopo.selection = points.map((_, i) => `${slug}#${i}`);
  }

  /** Clicking a route pill navigates to its page (issue #746): only its images show there, and
   * its path stays selected, so it is editable. The pill of the current route does not navigate:
   * it keeps the editing affordance (select its path or arm the placing of its start). */
  function pillClick(slug: string) {
    openRoutePage(slug);
    if (image?.drawable) selectRoute(slug);
  }

  function appendPoint(slug: string, at: { x: number; y: number }) {
    const points = pointsOf(slug);
    savePaths({ [slug]: [...points, newPoint(at)] });
    expandedTopo.selection = [`${slug}#${points.length}`];
    expandedTopo.placingSlug = undefined;
  }

  function removeOwnImage() {
    if (!image || !canRemoveOwnImage) return;
    appState.deleteTag(featureSlug, image.key as Key);
    appState.deleteTag(featureSlug, image.pathKey as Key);
    expandedTopo.image = undefined;
    resetEditing();
  }

  /** Dropping a route pill on the image appends a point to its path there */
  function handleImageDrop(event: DragEvent) {
    if (!appState.osmUser.loggedIn) return;
    event.preventDefault();
    const routeSlug = event.dataTransfer?.getData("text/plain");
    if (!routeSlug || !treeRoutes.some((r) => r.slug === routeSlug)) return;
    if (!canDraw()) return;
    const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
    appendPoint(routeSlug, {
      x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
      y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
    });
  }

  /** The traces of the displayed image, resolved with the same `pathsFor` as the thumbnails */
  const imagePaths = $derived(image ? (pathsFor?.(image) ?? []) : []);
  const selectedSlugs = $derived(
    new Set(expandedTopo.selection.map((k) => k.slice(0, k.lastIndexOf("#")))),
  );

  const imageIndex = $derived(
    image
      ? images.findIndex(
          (candidate) => candidate.normalizedTitle === image!.normalizedTitle,
        )
      : -1,
  );

  /** The hovered route is named next to the start of its path (issue #751): the label flips to the
   * left of the point near the right edge, so it stays inside the image */
  const hoveredPath = $derived(
    hoveredRouteSlug
      ? imagePaths.find((path) => path.slug === hoveredRouteSlug)
      : undefined,
  );
  const hoveredLabel = $derived.by(() => {
    if (!hoveredPath || hoveredPath.points.length === 0) return undefined;
    const at = hoveredPath.points[0]!;
    return {
      label: hoveredPath.label,
      color: hoveredPath.color ?? topoPathColor(hoveredPath.slug),
      x: Math.min(0.98, Math.max(0.02, at.x)),
      y: at.y,
      flip: at.x > 0.7,
    };
  });

  let routeList = $state<HTMLElement>();
  /** Hovering a path scrolls the pill of its route into view (issue #751) */
  $effect(() => {
    if (!hoveredRouteSlug) return;
    routeList
      ?.querySelector(`[data-route-slug="${CSS.escape(hoveredRouteSlug)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
</script>

<svelte:window onkeydown={onViewerKeydown} />

<Dialog.Root
  open={isOpen}
  onOpenChange={(next) => {
    if (!next) {
      expandedTopo.image = undefined;
      resetEditing();
      showAddPlaceholder = false;
    }
  }}
>
  <!-- Esc first leaves the editing (the paths are already saved), then closes (issue #725) -->
  <Dialog.Content
    onEscapeKeydown={(event) => {
      if (expandedTopo.selection.length === 0 && !expandedTopo.placingSlug) return;
      event.preventDefault();
      resetEditing();
    }}
    class="flex max-h-[92vh] w-[95vw] max-w-5xl flex-col gap-3 overflow-y-auto p-3 sm:max-w-5xl sm:p-4"
  >
    <Dialog.Header>
      <div class="flex items-center gap-2 pe-8">
        {#if images.length > 0 || onaddimage || showSectorSlug}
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
        {#if editable && !showAddPlaceholder}
          <!-- The path editing controls live in the top bar: no toolbar appears and shifts the
               layout when a point is selected (issue #725) -->
          <div class="ms-auto flex items-center gap-1">
            {#if expandedTopo.selection.length > 0}
              <Button
                size="icon-sm"
                variant="ghost"
                title="Remove the selected points (Delete)"
                aria-label="Remove the selected points"
                onclick={removeSelectedPoints}
              >
                <span class="icon-[lucide--trash-2] shrink-0 size-4"></span>
              </Button>
            {/if}
            <UndoControls />
          </div>
        {/if}
      </div>
    </Dialog.Header>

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
              class:cursor-grab={zoom > 1 && !panningFrom}
              class:cursor-grabbing={!!panningFrom}
              style:aspect-ratio={ratio}
              style:max-width={ratio ? `calc(65vh * ${ratio})` : undefined}
              style:transform={`translate(${pan.x}px, ${pan.y}px) scale(${zoom})`}
              role="application"
              aria-label="Image viewport, scroll to zoom, drag to pan"
              onpointerdown={startPan}
              onpointermove={movePan}
              onpointerup={endPan}
              onpointercancel={endPan}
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
                {#if ratio && editable}
                  <!-- Logged in, every path of the image is editable at once (issue #725). A clicked
                       path opens the page of its route (issue #746): its images show there, and the
                       selected path stays editable in the open viewer -->
                  <TopoPathEditor
                    paths={imagePaths}
                    {zoom}
                    bind:selection={expandedTopo.selection}
                    placing={Boolean(expandedTopo.placingSlug)}
                    highlightedSlug={hoveredRouteSlug}
                    onpathenter={(slug) => (hoveredRouteSlug = slug)}
                    onpathleave={() => (hoveredRouteSlug = undefined)}
                    onsave={savePaths}
                    onemptytap={(at) => {
                      if (expandedTopo.placingSlug) appendPoint(expandedTopo.placingSlug, at);
                    }}
                    onpathclick={openRoutePage}
                  />
                {:else if ratio}
                  <TopoOverlay
                    {ratio}
                    paths={imagePaths}
                    onpathclick={openRoutePage}
                    onpathenter={(slug) => (hoveredRouteSlug = slug)}
                    onpathleave={() => (hoveredRouteSlug = undefined)}
                    highlightedSlug={hoveredRouteSlug}
                  />
                {/if}
                {#if hoveredLabel && !invalidImage}
                  <!-- The name of the hovered route, next to the start of its path (issue #751) -->
                  <div
                    class="pointer-events-none absolute z-10 -translate-y-1/2 {hoveredLabel.flip
                      ? '-translate-x-full'
                      : ''}"
                    style:left={`${hoveredLabel.x * 100}%`}
                    style:top={`${hoveredLabel.y * 100}%`}
                  >
                    <span
                      class={`block max-w-48 truncate rounded-md border bg-background/90 px-1.5 py-0.5 text-xs font-medium shadow ${hoveredLabel.flip ? "me-1.5" : "ms-1.5"}`}
                      style:border-color={hoveredLabel.color}
                    >
                      {hoveredLabel.label}
                    </span>
                  </div>
                {/if}
              {/if}
            </div>
          </div>

          {#if zoom > 1}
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
          {#if editError}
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
            <div class="flex flex-col gap-1.5 sm:absolute sm:inset-0 sm:ps-1.5">
              <p class="text-xs text-muted-foreground">
                {placingRoute
                  ? `Tap on the image to place the start of ${placingRoute.name}.`
                  : "Drag points to move them, drag a midpoint or a + to add one. Shift+drag on the image to select several points, Delete removes them. Tap a path on the image to edit it, tap a route to open its page:"}
              </p>
              <!-- On mobile the pills take their full height and the dialog scrolls: a capped box
                   let them spill under the carousel (issue #719). On desktop they scroll within the
                   image height. The inner padding keeps the hover ring of the edge pills from being
                   clipped by the scroll box, with the wrapper padding reduced so they do not add up
                   (issue #765) -->
              <div
                bind:this={routeList}
                class="flex flex-wrap content-start gap-1.5 p-1.5 sm:min-h-0 sm:flex-1 sm:overflow-y-auto"
                aria-label="Routes of this image"
              >
                {#each treeRoutes as route (route.slug)}
                  {@const isEditing =
                    expandedTopo.placingSlug === route.slug || selectedSlugs.has(route.slug)}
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
                    data-route-slug={route.slug}
                    onclick={() => pillClick(route.slug)}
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

      {#if showSectorSlug}
        <!-- On a climb, all the images of the sector show on its page (issue #746): the button
             navigates there, keeping the viewer open. A text button at the bottom of the dialog,
             where the carousel of the sector's images normally sits (issue #764) -->
        <div>
          <Button
            size="sm"
            variant="outline"
            onclick={() => void goto(resolve("/world/[...slug]", { slug: showSectorSlug }))}
          >
            <span class="icon-[lucide--images] size-4" aria-hidden="true"></span>
            Show sector images
          </Button>
        </div>
      {/if}
    {:else}
      <p class="text-sm text-muted-foreground">Loading image…</p>
    {/if}
  </Dialog.Content>
</Dialog.Root>
