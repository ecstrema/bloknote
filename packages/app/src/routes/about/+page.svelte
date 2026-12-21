<script lang="ts">
  import { browser, version } from "$app/env";
  import { page, updated } from "$app/state";
  import { resolve } from "$app/paths";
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
  import { apiUrl } from "#lib/data/network/api-url.js";
  import { installPrompt } from "#lib/data/install-prompt.svelte.js";
  import { i18n } from "#lib/i18n.svelte.js";
  import plural from "../../locales/plural.js";
  import type { OsmFeature } from "osm-api";
  import ColibriIcon from "#components/colibri-icon.svelte";

  // The About page (issue #613): the former about dialog is a real page, and the downloads page
  // moved into it.

  const REPOSITORY = "https://github.com/ecstrema/bloknote";

  let checking = $state(false);
  /** Result of the last "Check for updates" (issue #230) */
  let appUpdate = $state(false);
  /** Whether the last app update check could not reach the server: it must not be reported as "up to date" */
  let appCheckFailed = $state(false);
  let dataUpdate = $state<{ version: string; bytes?: number }>();
  let checkedLabel = $state<string>();

  const buildId = $derived(
    version === "local" ? "local build" : version.slice(0, 7),
  );

  /** The commit date of the build, formatted deterministically for the prerender (issue #704) */
  const buildDateLabel = $derived(
    __APP_BUILD_DATE__
      ? new Date(__APP_BUILD_DATE__).toLocaleDateString("en", {
          day: "numeric",
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        })
      : "",
  );

  /** How old the locally stored dataset is, in a human-readable form */
  function dataAgeLabel(): string {
    const days = localDb.dataAgeDays;
    if (days === undefined) return "an unknown date";
    if (days <= 0) return "today";
    if (days === 1) return "yesterday";
    return `${days} days ago`;
  }

  /** What is stored locally: the whole dataset, or only the pages visited so far */
  const downloadedLabel = $derived.by(() => {
    switch (localDb.status) {
      case "ready":
        return "Full dataset downloaded";
      case "downloading":
        return localDb.total
          ? `Downloading… ${Math.min(100, Math.round((localDb.loaded / localDb.total) * 100))}%`
          : "Downloading…";
      case "error":
        return "Local storage unavailable";
      default:
        return "Only the pages you visited are stored";
    }
  });

  // The page reveals the real local database status
  $effect(() => {
    if (localDb.status === "unknown") void localDb.init();
  });

  async function checkForUpdates() {
    checking = true;
    try {
      appUpdate = false;
      appCheckFailed = false;
      dataUpdate = undefined;
      try {
        // The service worker checks for a newer deployment of the app itself
        appUpdate = await updated.check();
      } catch {
        // Offline or the browser denied the check: treated as "no update" below
      }
      if (!appUpdate) {
        // updated.check() also answers false when the version.json fetch fails (offline, a
        // captive portal or a proxy blocking the file): confirm with a direct fetch that bypasses
        // the HTTP cache, so a failed check is never reported as "everything is up to date"
        try {
          // The app is always built at the site root (base = "" in vite.config.ts): the version
          // document lives at the absolute /_app/version.json
          const response = await fetch("/_app/version.json", { cache: "no-store" });
          if (response.ok) {
            const data = (await response.json()) as { version?: string };
            appUpdate = !!data.version && data.version !== version;
          } else {
            appCheckFailed = true;
          }
        } catch {
          appCheckFailed = true;
        }
      }
      // The climbing dataset is versioned separately from the app
      try {
        if (navigator.onLine) {
          if (localDb.status === "unknown" && localDb.hasMarker)
            await localDb.init();
          if (localDb.ready && localDb.persistent) {
            const response = await fetch(apiUrl("", "data-version.json"), {
              cache: "no-store",
            });
            if (response.ok) {
              const data = (await response.json()) as {
                version?: number;
                bytes?: number;
              };
              if (
                data.version &&
                String(data.version) !== localDb.dataVersion
              ) {
                dataUpdate = {
                  version: String(data.version),
                  bytes: data.bytes,
                };
              }
            }
          }
        }
      } catch {
        // Network error: no data update detected
      }
      checkedLabel = new Date().toLocaleTimeString();
    } finally {
      checking = false;
    }
  }

  async function updateData() {
    if (!dataUpdate) return;
    const { version: dataVersion, bytes } = dataUpdate;
    dataUpdate = undefined;
    await localDb.refresh(dataVersion, bytes);
  }

  /** Deletes the whole local database: it is rebuilt by redownloading everything (issue #369) */
  async function clearData() {
    if (
      !confirm(
        "Delete all downloaded climbing data? It will be re-downloaded from scratch.",
      )
    )
      return;
    await localDb.destroy();
    window.location.reload();
  }

  /** Disables the service worker and clears the cached app: the next load is from the network (issue #369) */
  async function resetApp() {
    if (
      !confirm(
        "Reset the app? Offline caching is disabled and the page reloads from the network.",
      )
    )
      return;
    if ("serviceWorker" in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(
        registrations.map((registration) => registration.unregister()),
      );
    }
    if ("caches" in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
    window.location.reload();
  }

  // -------------------------------------------------------------------------------------------
  // Downloads: storage usage, and the offline images of a place (issue #579)
  // -------------------------------------------------------------------------------------------

  let usage = $state<StorageUsage>();
  let measured = $state(false);

  async function measure() {
    usage = await getStorageUsage();
    // The estimate takes a moment: distinguish "computing" from "unavailable" (issue #601)
    measured = true;
  }
  $effect(() => {
    void measure();
    // On a fresh visit the first measurement races the service worker filling the app cache, and
    // the dataset bucket only changes when a download finishes: re-measure in both cases
    if ("serviceWorker" in navigator) void navigator.serviceWorker.ready.then(() => measure());
  });
  $effect(() => {
    // Track the dataset status: it changes while it downloads and when it completes
    void localDb.status;
    void localDb.ready;
    void measure();
  });

  const segments = $derived.by(() => {
    if (!usage) return [];
    // The free space is not part of the stacked chart (issue #656): the browser usually has
    // gigabytes available, which flattened the used categories into an unreadable sliver. It is
    // still reported in the legend below.
    const list = [
      { key: "app", label: "Bloknote app", bytes: usage.app, color: "var(--primary)" },
      // The map tiles grow with the navigation: shown apart from the app itself (issue #603)
      { key: "tiles", label: "Map tiles", bytes: usage.tiles, color: "#3b82f6" },
      { key: "data", label: "Bloknote data", bytes: usage.data, color: "#22c55e" },
      { key: "images", label: "Images", bytes: usage.images, color: "#f59e0b" },
    ];
    let start = 0;
    return list
      .map((segment) => {
        const entry = { ...segment, start, end: start + segment.bytes };
        start = entry.end;
        return entry;
      })
      // Empty categories only say "0 B": they say nothing about what is stored, so hide them
      .filter((segment) => segment.bytes > 0);
  });
  const usedBytes = $derived(usage ? usage.app + usage.tiles + usage.data + usage.images : 0);
  let width = $state(0);

  let query = $state("");
  let results = $state<{ slug: string; name: string }[]>([]);
  let searching = $state(false);
  let searched = $state(false);
  let selectedSlug = $state<string>();
  let selectedName = $state("");
  /** Counting the images of a subtree takes a while on big regions like Europe: the panel must say so */
  let counting = $state(false);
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

  /** Continents are the first-generation slugs without a parent ("europe", "north-america") */
  function isContinent(slug: string): boolean {
    return !slug.includes("/");
  }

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
    // Continents cannot be downloaded (issue #613): keep them out of the picker
    const places = slugs.filter((slug) => !isContinent(slug)).slice(0, 30);
    const elements = await localDb.getElements(places);
    results = places.map((slug) => ({
      slug,
      name: getLocalizedName(elements[slug] as OsmFeature) || slug.split("/").at(-1) || slug,
    }));
    searching = false;
    searched = true;
    // A single match is unambiguous: select it without a click (issue #613)
    if (results.length === 1) void selectPlace(results[0]!.slug);
  }

  async function selectPlace(slug: string) {
    selectedSlug = slug;
    failures = 0;
    counting = true;
    // The previous selection must not linger while the new one is counted (Europe takes a while)
    images = [];
    // The name is resolved from the dataset (issue #600): a new search must not make the title of
    // the selected place fall back to its raw slug
    try {
      const elements = await localDb.getElements([slug]);
      selectedName = getLocalizedName(elements[slug] as OsmFeature) || slug;
    } catch {
      selectedName = slug;
    }
    // Continents hold too many images to download: Wikimedia throttles bulk fetching, and the
    // downloads failed in batches (issue #613). They are kept out of the search results; this
    // only guards the deep links (?images=europe).
    if (isContinent(slug)) {
      counting = false;
      return;
    }
    const collected = await collectSubtreeImages(slug);
    // A newer selection may have started while this one was counted: only it may update the panel
    if (selectedSlug !== slug) return;
    images = collected;
    offlineUrls = await offlineImageUrls();
    counting = false;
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

<div class="mx-auto w-full max-w-5xl">
  <section class="border-t py-6">
    <h2 class="font-medium">About Bloknote</h2>
    <p class="mt-1 text-sm text-muted-foreground">
      A free and open-source climbing directory built on OpenStreetMap. Your
      data stays yours, and improvements you make here are live across
      multiple other apps. Read the
      <a class="text-primary hover:underline" href={resolve("/docs")}>
        documentation
      </a> for the details.
    </p>

    <div class="mt-4 grid gap-2 text-sm">
      <p>
        <span class="font-medium">Version</span>
        {#if version !== "local"}
          <a
            class="text-primary hover:underline"
            href={`${REPOSITORY}/commit/${version}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            {buildId}
          </a>
        {:else}
          {buildId}
        {/if}
        {#if buildDateLabel}
          from {buildDateLabel}
        {/if}
      </p>
      <p>
        <span class="font-medium">Climbing data</span> from {dataAgeLabel()} (version
        {localDb.dataVersion ?? "none"})
      </p>
      <p class="text-muted-foreground">{downloadedLabel}</p>
    </div>

    <div class="mt-4 flex flex-wrap items-center gap-2">
      {#if checking}
        <Button variant="outline" disabled>Checking…</Button>
      {:else}
        <Button variant="outline" onclick={checkForUpdates}>
          Check for updates
        </Button>
      {/if}
      {#if appUpdate}
        <Button onclick={() => window.location.reload()}>
          Reload to update
        </Button>
      {/if}
      {#if dataUpdate}
        <Button onclick={updateData}>Download new climbing data</Button>
      {/if}
      {#if installPrompt.available}
        <!-- Browsers supporting programmatic installs offer the prompt here (issue #649) -->
        <Button onclick={() => void installPrompt.install()}>Install the app</Button>
      {/if}
    </div>
    {#if checkedLabel && !appUpdate && !dataUpdate}
      {#if appCheckFailed}
        <p class="mt-2 text-xs text-destructive">
          The update check could not reach the server (offline?). Try again when connected.
        </p>
      {:else}
        <p class="mt-2 text-xs text-muted-foreground">
          Everything is up to date (checked at {checkedLabel}).
        </p>
      {/if}
    {/if}

    <div class="mt-4 flex flex-wrap items-center gap-2 border-t pt-3">
      <Button variant="outline" onclick={clearData}>
        Clear downloaded data
      </Button>
      <Button variant="destructive" onclick={resetApp}>Reset the app</Button>
    </div>
    <p class="mt-2 text-xs text-muted-foreground">
      Clearing the data forces a full redownload on the next load. Resetting the
      app additionally disables offline caching (the service worker) and drops
      the cached app files.
    </p>

    <div class="mt-4 flex flex-wrap gap-4 text-sm">
      <a
        class="flex items-center gap-1.5 text-primary hover:underline"
        href={REPOSITORY}
        target="_blank"
        rel="noopener noreferrer"
      >
        <span class="icon-[lucide--github] size-4 shrink-0" aria-hidden="true"></span>
        Star on GitHub
      </a>
      <a
        class="flex items-center gap-1.5 text-primary hover:underline"
        href={`${REPOSITORY}/issues`}
        target="_blank"
        rel="noopener noreferrer"
      >
        <span class="icon-[lucide--bug] size-4 shrink-0" aria-hidden="true"></span>
        Report an issue
      </a>
      <a
        class="flex items-center gap-1.5 text-primary hover:underline"
        href="https://colibri.social/invite/did:plc:gieqphtc3brfdecvpzur7leb/zNKqSs7D9C"
        target="_blank"
        rel="noopener noreferrer"
      >
        <ColibriIcon />
        Join the chat
      </a>
    </div>
  </section>

  <section class="border-t py-6">
    <h2 class="font-medium">Storage usage</h2>
    <p class="mt-1 text-sm text-muted-foreground">
      What Bloknote keeps on this device: the app itself with the cached map tiles, the downloaded
      climbing dataset, and the images made available offline. The free space is the browser's own
      estimate of what it will still let this site store.
    </p>
    {#if usage}
      {#if segments.length === 0}
        <p class="mt-4 text-sm text-muted-foreground">
          Nothing is stored on this device yet: the app fills this as you browse
          and download data.
        </p>
      {:else}
      <div class="mt-4 flex flex-col gap-3">
        <div class="relative w-full" bind:clientWidth={width} role="presentation">
          {#if width > 0}
            <Chart
              data={segments}
              x="bytes"
              y="row"
              xDomain={[0, Math.max(1, usedBytes)]}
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
                    {#if segmentWidth >= 40}
                      <!-- Each usage is written on its own segment, not only in the legend below (issue #695) -->
                      <text
                        x={x + segmentWidth / 2}
                        y={(context.yScale("all") ?? 0) + (context.yScale.bandwidth?.() ?? 0) / 2}
                        text-anchor="middle"
                        dominant-baseline="central"
                        font-size="10"
                        fill="white"
                        style="paint-order:stroke;stroke:rgb(0 0 0 / 0.35);stroke-width:2px"
                      >
                        {formatBytes(segment.bytes)}
                      </text>
                    {/if}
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
          {#if usage.rest > 0}
            <!-- @wc-context: Storage space still available on the device -->
            <span class="inline-flex items-center gap-1.5">
              <span class="size-2.5 rounded-xs bg-muted" aria-hidden="true"></span>
              <span class="font-medium text-foreground">{formatBytes(usage.rest)}</span>
              Free space
            </span>
          {/if}
          <!-- The total used at the end of the legend (issue #695) -->
          <span class="ml-auto inline-flex items-center gap-1.5">
            <span class="font-medium text-foreground">{formatBytes(usedBytes)}</span>
            used
          </span>
        </div>
      </div>
      {/if}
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
      Search for a country or a region to cache the Wikimedia Commons images of all its
      climbs. Downloaded images are kept on the device and shown even without a connection.
    </p>

    <div class="mt-4 flex max-w-md items-center gap-2">
      <Input
        placeholder="Search a country or region…"
        aria-label="Search a country or region"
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
      <p class="mt-2 text-sm text-muted-foreground">No country or region matches.</p>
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
          {#if !counting && images.length > 0}
            <p class="text-xs text-muted-foreground">
              {availableCount} of {images.length} images already available
            </p>
          {/if}
        </div>
        {#if counting}
          <p class="mt-1 flex items-center gap-2 text-sm text-muted-foreground">
            <span aria-hidden="true" class="icon-[lucide--loader-circle] inline size-3.5 animate-spin"></span>
            Counting the images of the whole subtree…
          </p>
        {:else if selectedSlug && isContinent(selectedSlug)}
          <p class="mt-1 text-sm text-muted-foreground">
            Continents hold too many images to download at once: pick a country
            or a region instead.
          </p>
        {:else if images.length === 0}
          <p class="mt-1 text-sm text-muted-foreground">This place has no Commons images to download.</p>
        {:else}
          <div class="mt-3 flex flex-wrap items-center gap-2">
            <Button onclick={download} disabled={busy || availableCount === images.length}>
              {availableCount === images.length
                ? "All images downloaded"
                : busy
                  ? `Downloading ${progress.done}/${progress.total}…`
                  : plural(
                      images.length - availableCount,
                      ["Download # image", "Download # images"],
                      i18n.locale,
                    )}
            </Button>
            {#if failures > 0}
              <span class="text-xs text-destructive">{failures} failed</span>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
  </section>
</div>

