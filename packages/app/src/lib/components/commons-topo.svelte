<script lang="ts">
  import { getAppState } from "#lib/data/app-state.js";
  import type { OsmFeature } from "osm-api";
  import { featureToType } from "#lib/data/parse/data.js";
  import { getParentSlug } from "#lib/helpers/slug.js";
  import AddImageDialog from "./topo/add-image-dialog.svelte";
  import { expandedTopo } from "./topo/expanded-topo.svelte.js";
  import {
    commonsImageKey,
    directCommonsImage,
    expandCommonsCategories,
    fetchCommonsCategoryFiles,
    findMatchingImageTag,
    findNextImageTagKey,
    getImagesFromTags,
    getRelatedTreeRoutes,
    getReusableTreeImages,
    isCommonsCategory,
    parsePath,
    topoPathColor,
    type CommonsImage,
    type ResolvedImage,
    type RouteOverlayPath,
  } from "./topo/topo-helpers.js";
  import TopoOverlay from "./topo/topo-overlay.svelte";
  import TopoViewer from "./topo/topo-viewer.svelte";
  import plural from "../../locales/plural.js";
  import { i18n } from "#lib/i18n.svelte.js";
  import { untrack } from "svelte";

  let {
    feature,
    featureSlug,
    embedded = false,
  }: {
    feature: OsmFeature;
    featureSlug: string;
    embedded?: boolean;
  } = $props();
  const appState = getAppState();
  const tags = $derived(feature.tags ?? {});

  // Only the sector shows the images of all its routes (issue #746): on a climb, the carousel
  // shows the images of the climb itself.
  const isRoute = $derived(featureToType(feature) === "route");
  const ownImages = $derived(getImagesFromTags(tags));
  const treeRoutes = $derived(getRelatedTreeRoutes(appState.tree, featureSlug));
  const reusableImages = $derived(getReusableTreeImages(appState.tree, featureSlug, ownImages));

  const routeImages = $derived(
    isRoute ? [] : treeRoutes.flatMap((route) => getImagesFromTags(route.feature.tags)),
  );

  /** The files of the Commons categories (issue #722), by normalized category title */
  let categoryFiles = $state<Record<string, string[] | undefined>>({});
  let loadingCategories = $state<Record<string, boolean>>({});

  // Each category is fetched once. The loading state is written untracked: the effect re-ran on
  // it and its cleanup dropped the fetch in flight, so categories stayed "Loading…" (issue #722).
  // A failed fetch (offline) is retried when the images change.
  $effect(() => {
    const titles = new Set(
      [...ownImages, ...routeImages, ...reusableImages].filter(isCommonsCategory).map((img) => img.normalizedTitle),
    );
    untrack(() => {
      for (const title of titles) {
        if (categoryFiles[title] || loadingCategories[title]) continue;
        loadingCategories[title] = true;
        fetchCommonsCategoryFiles(title)
          .then((files) => (categoryFiles[title] = files))
          .catch(() => {})
          .finally(() => (loadingCategories[title] = false));
      }
    });
  });

  /** The images of the feature then of its routes, each category replaced by its files */
  const carouselImages = $derived.by(() => {
    const seen = new Set<string>();
    return expandCommonsCategories([...ownImages, ...routeImages], categoryFiles).filter((img) => {
      const key = commonsImageKey(img.title);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });

  /** The images offered by the viewer (issue #746): the carousel of the feature, plus the open
   * image when it comes from another page — navigating from the sector to a route keeps the sector
   * topo open, and the carousel still offers it next to the images of the route */
  const viewerImages = $derived.by(() => {
    const open = expandedTopo.image;
    if (!open || carouselImages.some((img) => img.normalizedTitle === open.normalizedTitle))
      return carouselImages;
    return [open, ...carouselImages];
  });

  /** The embedded card shows the image with the most traces: it is likely the most informative one (issue #686) */
  const embeddedImage = $derived.by(() => {
    let best: CommonsImage | undefined;
    let bestTraces = -1;
    for (const image of carouselImages) {
      const traces = overlayPathsFor(image).length;
      if (traces > bestTraces) {
        best = image;
        bestTraces = traces;
      }
    }
    return best;
  });

  let ratios = $state<Record<string, number | undefined>>({});
  let failedImages = $state<Record<string, boolean>>({});

  let addOpen = $state(false);

  /** The sector of the current route, when it has one: the viewer offers its images (issue #746) */
  const sectorSlug = $derived.by(() => {
    if (!isRoute) return undefined;
    const parent = appState.tree.getParentReactiveNode(featureSlug);
    if (!parent || parent.feature.type === "geographic") return undefined;
    return getParentSlug(featureSlug);
  });

  function overlayPathsFor(image: CommonsImage): RouteOverlayPath[] {
    const paths: RouteOverlayPath[] = [];
    const seenSlugs = new Set<string>();
    if (!image.drawable) return paths;

    const ownPoints = parsePath(tags[image.pathKey]);
    if (ownPoints.length > 0) {
      seenSlugs.add(featureSlug);
      paths.push({
        slug: featureSlug,
        label: feature.tags?.name ?? "",
        points: ownPoints,
        active: true,
        color: topoPathColor(featureSlug),
      });
    }

    for (const route of treeRoutes) {
      if (seenSlugs.has(route.slug)) continue;
      const match = findMatchingImageTag(route.feature.tags, image.title);
      if (!match) continue;
      const points = parsePath(route.feature.tags?.[match.pathKey]);
      if (points.length === 0) continue;
      seenSlugs.add(route.slug);
      paths.push({
        slug: route.slug,
        label: route.name,
        points,
        active: route.slug === featureSlug,
        color: topoPathColor(route.slug),
      });
    }

    return paths;
  }

  function attachImageToFeature(title: string) {
    if (!appState.osmUser.loggedIn) return;
    if (findMatchingImageTag(tags, title)) return;
    const tagKey = findNextImageTagKey(tags);
    appState.setTag(featureSlug, tagKey, title);
  }

  /** Opens the expanded image in the shared store (issue #746) */
  function expandImage(image: CommonsImage) {
    expandedTopo.image = image;
  }
</script>

{#snippet letterboxedImage(image: CommonsImage, imageData: ResolvedImage | undefined, hoverZoom: boolean)}
  {@const ratio = ratios[image.normalizedTitle]}
  {#if imageData && !failedImages[image.normalizedTitle]}
    <!-- Letterboxed instead of cropped so the traces overlay stays aligned with the image (issue #686) -->
    <div
      class={hoverZoom ? "relative h-full transition group-hover:scale-[1.02]" : "relative h-full"}
      style:aspect-ratio={ratio}
    >
      <img
        src={imageData.src}
        alt={feature.tags?.name ?? "Climbing image"}
        class="block h-full w-auto select-none"
        onload={(event) => {
          const { naturalWidth, naturalHeight } = event.currentTarget as HTMLImageElement;
          if (naturalWidth && naturalHeight) ratios[image.normalizedTitle] = naturalWidth / naturalHeight;
        }}
        onerror={() => (failedImages[image.normalizedTitle] = true)}
      />
      {#if ratio}
        <TopoOverlay {ratio} paths={overlayPathsFor(image)} compact />
      {/if}
    </div>
  {:else if loadingCategories[image.normalizedTitle]}
    <span class="px-3 text-xs text-muted-foreground">Loading…</span>
  {:else}
    <span class="px-3 text-xs text-muted-foreground">Image unavailable</span>
  {/if}
{/snippet}

{#snippet imageButton(image: CommonsImage)}
  {@const imageData = directCommonsImage(image, categoryFiles)}
  <button
    type="button"
    class="group relative flex h-40 shrink-0 snap-start items-center justify-center overflow-hidden text-left transition sm:h-44"
    style:aspect-ratio={ratios[image.normalizedTitle] ?? 4 / 3}
    aria-label="Expand image"
    onclick={() => expandImage(image)}
  >
    {@render letterboxedImage(image, imageData, false)}
  </button>
{/snippet}

{#if embedded}
  {@const image = embeddedImage}
  {#if image}
    {@const imageData = directCommonsImage(image, categoryFiles)}
    <button
      type="button"
      class="group relative flex aspect-square w-full items-center justify-center overflow-hidden bg-muted text-left"
      aria-label={plural(carouselImages.length, ["Show image", "Show # images"], i18n.locale)}
      onclick={() => expandImage(image)}
    >
      {@render letterboxedImage(image, imageData, true)}
      <span
        class="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-md bg-background/90 px-2.5 py-1 text-xs font-medium opacity-0 shadow transition group-hover:opacity-100 group-focus-visible:opacity-100"
      >
        {plural(carouselImages.length, ["Show image", "Show # images"], i18n.locale)}
      </span>
    </button>
  {:else}
    <button
      type="button"
      class="flex aspect-square w-full flex-col items-center justify-center gap-2 bg-muted/30 text-muted-foreground hover:bg-muted/50 hover:text-foreground"
      onclick={() => (addOpen = true)}
    >
      <span class="icon-[lucide--image-plus] size-7" aria-hidden="true"></span>
      <span class="text-xs font-medium">Add image...</span>
    </button>
  {/if}
{:else}
  <section class="flex flex-col gap-2" aria-label="Images">
    <div class="flex items-center justify-between gap-2">
      <h2 class="text-sm font-semibold">Images</h2>
    </div>

    <div class="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2">
      {#each carouselImages as image (image.normalizedTitle)}
        {@render imageButton(image)}
      {/each}

      <button
        type="button"
        class="flex h-40 w-40 shrink-0 cursor-pointer snap-start flex-col items-center justify-center gap-2 rounded-md border border-dashed text-muted-foreground transition hover:border-foreground/40 hover:text-foreground sm:h-44 sm:w-44"
        onclick={() => (addOpen = true)}
      >
        <span aria-hidden="true" class="icon-[lucide--image-plus] shrink-0 size-7"></span>
        <span class="text-xs font-medium">Add image...</span>
      </button>
    </div>
  </section>
{/if}

<TopoViewer
  imageData={expandedTopo.image ? directCommonsImage(expandedTopo.image, categoryFiles) : undefined}
  bind:ratio={
    () => (expandedTopo.image ? ratios[expandedTopo.image.normalizedTitle] : undefined),
    (v) => {
      if (expandedTopo.image && v) ratios[expandedTopo.image.normalizedTitle] = v;
    }
  }
  {featureSlug}
  featureName={feature.tags?.name ?? ""}
  canRemoveOwnImage={expandedTopo.image
    ? ownImages.some((img) => img.key === expandedTopo.image?.key)
    : false}
  {treeRoutes}
  images={viewerImages}
  thumbSrc={(image) => directCommonsImage(image, categoryFiles)?.src}
  pathsFor={overlayPathsFor}
  showSectorSlug={sectorSlug}
  onaddimage={() => {
    expandedTopo.image = undefined;
    addOpen = true;
  }}
/>

<AddImageDialog
  bind:open={addOpen}
  {reusableImages}
  {categoryFiles}
  {ownImages}
  onadd={attachImageToFeature}
/>
