<script lang="ts">
  import { browser } from "$app/env";
  import { page } from "$app/state";
  import { Chart, Layer, Rect } from "layerchart/svg";
  import { scaleBand, scaleLinear } from "d3-scale";
  import { Button } from "#components/ui/button/index.js";
  import { Input } from "#components/ui/input/index.js";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import type { SearchFilters } from "#lib/data/db/types.js";
  import {
    collectSubtreeImages,
    downloadImages,
    formatBytes,
    getStorageUsage,
    offlineImageUrls,
    type OfflineImage,
    type StorageUsage,
  } from "#lib/data/downloads.js";
  import { getLocalizedName } from "#lib/data/parse/localized-name.js";
  import type { OsmFeature } from "osm-api";

  // The downloads page (issue #579): what the offline app stores, and making the topo images
  // of a place available offline

  let usage = $state<StorageUsage>();
  let measured = $state(false);

  async function measure() {
    usage = await getStorageUsage();
    // The estimate takes a moment: distinguish "computing" from "unavailable" (issue #601)
    measured = true;
  }
  $effect(() => {
    void measure();
  });

  const segments = $derived.by(() => {
    if (!usage) return [];
    const list = [
      { key: "app", label: "Bloknote app", bytes: usage.app, color: "var(--primary)" },
      // The map tiles grow with the navigation: shown apart from the app itself (issue #603)
      { key: "tiles", label: "Map tiles", bytes: usage.tiles, color: "#3b82f6" },
      { key: "data", label: "Bloknote data", bytes: usage.data, color: "#22c55e" },
      { key: "images", label: "Images", bytes: usage.images, color: "#f59e0b" },
      // @wc-context: Storage space still available on the device
      { key: "rest", label: "Free space", bytes: usage.rest, color: "var(--muted)" },
    ];
    let start = 0;
    return list.map((segment) => {
      const entry = { ...segment, start, end: start + segment.bytes };
      start = entry.end;
      return entry;
    });
  });
  let width = $state(0);

  // -------------------------------------------------------------------------------------------
  // Offline images: search a place in the local dataset, then download its subtree images
  // -------------------------------------------------------------------------------------------

  let query = $state("");
  let results = $state<{ slug: string; name: string }[]>([]);
  let searching = $state(false);
  let searched = $state(false);
  let selectedSlug = $state<string>();
  let selectedName = $state("");
  let images = $state<OfflineImage[]>([]);
  let offlineUrls = $state(new Set<string>());
  let busy = $state(false);
  let progress = $state({ done: 0, total: 0 });
  let failures = $state(0);

  /** A place opened from the images dialog arrives as ?images=slug (issue #579) */
  $effect(() => {
    if (!browser) return;
    const slug = page.url.searchParams.get("images");
    if (slug) void selectPlace(slug);
  });

  async function searchPlaces() {
    if (!localDb.ready || !query.trim()) return;
    searching = true;
    searched = false;
    const slugs: string[] = [];
    const search = localDb.filter(
      // Geographic folders only (issue #600): the crags of a region are reached from its subtree,
      // and the individual areas cluttered the picker
      { text: query.trim(), types: ["geographic"], styles: [], tags: [] } satisfies SearchFilters,
      (batch) => slugs.push(...batch),
    );
    await search.next();
    search.cancel();
    const elements = await localDb.getElements(slugs.slice(0, 30));
    results = slugs.slice(0, 30).map((slug) => ({
      slug,
      name: getLocalizedName(elements[slug] as OsmFeature) || slug.split("/").at(-1) || slug,
    }));
    searching = false;
    searched = true;
  }

  async function selectPlace(slug: string) {
    selectedSlug = slug;
    failures = 0;
    // The name is resolved from the dataset (issue #600): a new search must not make the title of
    // the selected place fall back to its raw slug
    try {
      const elements = await localDb.getElements([slug]);
      selectedName = getLocalizedName(elements[slug] as OsmFeature) || slug;
    } catch {
      selectedName = slug;
    }
    images = await collectSubtreeImages(slug);
    offlineUrls = await offlineImageUrls();
  }

  async function download() {
    if (busy || images.length === 0) return;
    busy = true;
    progress = { done: 0, total: images.length };
    failures = await downloadImages(images, (done, total) => (progress = { done, total }));
    busy = false;
    offlineUrls = await offlineImageUrls();
    void measure();
  }

  const availableCount = $derived(images.filter((image) => offlineUrls.has(image.url)).length);
</script>

<section class="border-t py-6">
  <h2 class="font-medium">Storage usage</h2>
  <p class="mt-1 text-sm text-muted-foreground">
    What Bloknote keeps on this device: the app itself with the cached map tiles, the downloaded
    climbing dataset, and the images made available offline. The free space is the browser's own
    estimate of what it will still let this site store.
  </p>
  {#if usage}
    <div class="mt-4 flex flex-col gap-3">
      <div class="relative w-full" bind:clientWidth={width} role="presentation">
        {#if width > 0}
          <Chart
            data={segments}
            x="bytes"
            y="row"
            xDomain={[0, Math.max(1, usage.app + usage.tiles + usage.data + usage.images + usage.rest)]}
            yDomain={["all"]}
            xScale={scaleLinear()}
            yScale={scaleBand()}
            height={22}
            {width}
            padding={{ top: 2, right: 0, bottom: 2, left: 0 }}
          >
            {#snippet children({ context })}
              <Layer role="img" aria-label="Storage usage">
                {#each segments as segment (segment.key)}
                  {@const x = context.xScale(segment.start) ?? 0}
                  {@const segmentWidth = (context.xScale(segment.end) ?? 0) - x}
                  <Rect
                    {x}
                    y={context.yScale("all")}
                    width={segmentWidth}
                    height={context.yScale.bandwidth?.()}
                    fill={segment.color}
                  />
                {/each}
              </Layer>
            {/snippet}
          </Chart>
        {/if}
      </div>
      <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {#each segments as segment (segment.key)}
          <span class="inline-flex items-center gap-1.5">
            <span class="size-2.5 rounded-xs" style:background-color={segment.color} aria-hidden="true"></span>
            <span class="font-medium text-foreground">{formatBytes(segment.bytes)}</span>
            {segment.label}
          </span>
        {/each}
      </div>
    </div>
  {:else if measured}
    <p class="mt-2 text-sm text-muted-foreground">Storage usage is not available in this browser.</p>
  {:else}
    <p class="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
      <span aria-hidden="true" class="icon-[lucide--loader-circle] inline size-3.5 animate-spin"></span>
      Computing the storage usage…
    </p>
  {/if}
</section>




<section class="border-t py-6">
  <h2 class="font-medium">Images available offline</h2>
  <p class="mt-1 text-sm text-muted-foreground">
    Pick a region to cache the Wikimedia Commons images of all its climbs. Downloaded
    images are kept on the device and shown even without a connection.
  </p>

  <div class="mt-4 flex max-w-md items-center gap-2">
    <Input
      placeholder="Search a place…"
      aria-label="Search a place"
      bind:value={query}
      onkeydown={(event) => {
        if (event.key === "Enter") void searchPlaces();
      }}
    />
    <Button onclick={searchPlaces} disabled={!localDb.ready || searching || !query.trim()}>Search</Button>
  </div>
  {#if !localDb.ready}
    <p class="mt-2 text-sm text-muted-foreground">
      The climbing dataset is not downloaded yet: download it from the sidebar first to pick places here.
    </p>
  {:else if searched && results.length === 0}
    <p class="mt-2 text-sm text-muted-foreground">No place matches.</p>
  {/if}
  {#if results.length > 0}
    <ul class="mt-3 flex max-w-md flex-col gap-1">
      {#each results as result (result.slug)}
        <li>
          <button
            type="button"
            class="w-full cursor-pointer rounded-md border bg-muted/40 px-3 py-2 text-start text-sm hover:border-foreground/40"
            class:ring-1={selectedSlug === result.slug}
            class:ring-primary={selectedSlug === result.slug}
            onclick={() => void selectPlace(result.slug)}
          >
            {result.name}
          </button>
        </li>
      {/each}
    </ul>
  {/if}

  {#if selectedSlug}
    <div class="mt-4 rounded-md border p-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <p class="text-sm font-medium">{selectedName}</p>
        {#if images.length > 0}
          <p class="text-xs text-muted-foreground">
            {availableCount} of {images.length} images already available
          </p>
        {/if}
      </div>
      {#if images.length === 0}
        <p class="mt-1 text-sm text-muted-foreground">This place has no Commons images to download.</p>
      {:else}
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <Button onclick={download} disabled={busy || availableCount === images.length}>
            {availableCount === images.length
              ? "All images downloaded"
              : busy
                ? `Downloading ${progress.done}/${progress.total}…`
                : `Download ${images.length - availableCount} images`}
          </Button>
          {#if failures > 0}
            <span class="text-xs text-destructive">{failures} failed</span>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</section>
