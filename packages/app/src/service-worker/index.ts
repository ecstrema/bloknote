import { self } from "$app/service-worker";
import { immutable, assets } from "$app/manifest";
import { resolve } from "$app/paths";
import { cliffTilesRange } from "./cliff-tiles.js";

// Caches have stable names: an app update only downloads what actually changed. Immutable assets
// are content-hashed, so unchanged chunks (like the maplibre bundle) keep their url and their
// cached copy across updates. Fresh pages still arrive through the network-first strategy below.
const APP_CACHE = "app-v1";
const MAP_TILES_CACHE = "map-tiles-v1";
const API_CACHE = "api-v1";
// Blocks of the worldwide cliff tile archive (issue #616), keyed by archive version and offset
const CLIFF_TILES_CACHE = "cliff-tiles-v1";

// Wikimedia Commons topo images: cached apart from the app and the data, so they survive app and
// dataset updates. Unreferenced images are pruned with a simple FIFO cap: the least recently
// downloaded first. The check runs every few downloads and only touches the cache key list.
const COMMONS_IMAGES_CACHE = "commons-images-v1";
const COMMONS_IMAGES_LIMIT = 500;
const COMMONS_PRUNE_EVERY = 25;

// Every cache grows with usage (issue #657): map tiles with browsing, the static-API files with
// the pages visited, the cliff tile blocks with the areas viewed. Each cache prunes its oldest
// entries first once it exceeds its cap, like the Commons images.
const MAP_TILES_LIMIT = 8000;
const MAP_TILES_PRUNE_EVERY = 250;
const API_FILES_LIMIT = 600;
const API_PRUNE_EVERY = 25;
const CLIFF_BLOCKS_LIMIT = 3000; // 32 KiB blocks: ~100 MB
const CLIFF_BLOCKS_PRUNE_EVERY = 100;

const isPmtilesArchive = (request: Request) => new URL(request.url).pathname.endsWith(".pmtiles");

/**
 * Throttled FIFO pruner: only every `every` calls actually lists and prunes the cache, dropping
 * the oldest entries (only those matching `filter` when given) until `limit` * 0.8 remain.
 */
function fifoPruner(
  cacheName: string,
  limit: number,
  every: number,
  filter?: (request: Request) => boolean,
): () => Promise<void> {
  let puts = 0;
  return () => {
    if (++puts % every !== 0) return Promise.resolve();
    return pruneCacheFifo(cacheName, limit, filter);
  };
}

const pruneCommonsImages = fifoPruner(COMMONS_IMAGES_CACHE, COMMONS_IMAGES_LIMIT, COMMONS_PRUNE_EVERY);
const pruneMapTiles = fifoPruner(MAP_TILES_CACHE, MAP_TILES_LIMIT, MAP_TILES_PRUNE_EVERY);
const pruneApiFiles = fifoPruner(API_CACHE, API_FILES_LIMIT, API_PRUNE_EVERY, (request) => !isPmtilesArchive(request));
const isCliffBlock = (request: Request) => new URL(request.url).searchParams.has("block");
const pruneCliffBlocks = fifoPruner(CLIFF_TILES_CACHE, CLIFF_BLOCKS_LIMIT, CLIFF_BLOCKS_PRUNE_EVERY, isCliffBlock);

const KEPT_CACHES = new Set([APP_CACHE, MAP_TILES_CACHE, API_CACHE, CLIFF_TILES_CACHE, COMMONS_IMAGES_CACHE]);
const IMMUTABLE_PATH = `${resolve("/").replace(/\/$/, "")}/_app/immutable/`;
const CLIENT_METADATA_PATH = `${resolve("/").replace(/\/$/, "")}/client-metadata.json`;

const ASSETS = [
  ...immutable.map((a) => resolve(a.path)), // the app itself
  ...assets.map((a) => resolve(a.path)), // everything in `static`
  resolve("/404.html"), // the SPA fallback, served offline for pages never visited online (issue #459)
].filter((path) => path !== CLIENT_METADATA_PATH);

self.addEventListener("install", (event) => {
  // Only download the files that are not cached yet
  async function cacheMissingFiles() {
    if (import.meta.env.DEV) return;
    const cache = await caches.open(APP_CACHE);
    await Promise.all(
      ASSETS.map(async (url) => {
        if (await cache.match(url)) return;
        try {
          const res = await fetch(url);
          if (res.ok) await cache.put(url, res);
        } catch {
          // Offline install: the files are simply fetched on demand later
        }
      }),
    );
  }

  event.waitUntil(cacheMissingFiles());
});

self.addEventListener("activate", (event) => {
  // Remove caches from previous versions of the service worker: the old per-version app caches
  // and any other cache no longer kept here. Map tiles and Commons images are preserved.
  async function deleteOldCaches() {
    for (const key of await caches.keys()) {
      if (!KEPT_CACHES.has(key)) {
        await caches.delete(key);
        continue;
      }
      // Drop edit-map pages cached by previous service worker versions (issue #176), and any
      // stale client-metadata.json that older versions precached (issue #231)
      if (key === APP_CACHE) {
        const cache = await caches.open(key);
        await cache.delete(CLIENT_METADATA_PATH);
        for (const request of await cache.keys()) {
          if (isEditMapPath(new URL(request.url).pathname)) await cache.delete(request);
        }
        // Drop blog pages cached by previous service worker versions: the blog is online-only
        for (const request of await cache.keys()) {
          if (isBlogPath(new URL(request.url).pathname)) await cache.delete(request);
        }
      }
    }
    // Shrink the caches that grew beyond their caps with previous versions (issue #657)
    await Promise.all([
      pruneCacheFifo(MAP_TILES_CACHE, MAP_TILES_LIMIT),
      pruneCacheFifo(API_CACHE, API_FILES_LIMIT, (request) => !isPmtilesArchive(request)),
      // The whole regional cliff archives cached by previous versions (the cliffs are one
      // worldwide archive now, cached block by block)
      pruneCacheFifo(API_CACHE, 0, isPmtilesArchive),
      pruneCacheFifo(CLIFF_TILES_CACHE, CLIFF_BLOCKS_LIMIT, isCliffBlock),
    ]);
  }

  event.waitUntil(deleteOldCaches());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);

  // Map tile and style caching (OpenFreeMap vector tiles, fonts, sprites, OpenTopoMap, etc.)
  if (
    url.hostname.includes("openfreemap.org") ||
    url.hostname.includes("opentopomap.org") ||
    url.hostname.includes("tile.openstreetmap.org") ||
    url.pathname.endsWith(".pbf")
  ) {
    event.respondWith(handleMapTile(event.request));
    return;
  }

  // Topo images from Wikimedia Commons: cache-first, kept across app and data updates
  if (url.hostname === "upload.wikimedia.org" || url.hostname === "commons.wikimedia.org") {
    // The commons api answers are dynamic: only the image files are cached
    if (url.hostname === "commons.wikimedia.org" && !url.pathname.startsWith("/wiki/Special:FilePath/")) return;
    event.respondWith(handleCommonsImage(event.request));
    return;
  }

  // Cross-origin requests (other than the ones handled above) go straight to the network.
  if (url.origin !== self.location.origin) return;

  // The static API files of visited pages are cached apart from the app shell (issue #580): they
  // are the last-resort data source offline, when the SQLite dataset is unavailable (low-data
  // mode, first visit, or a database lost to a version mismatch). The bulk dataset downloads and
  // the version document stay live: they drive the dataset download and its update checks.
  if (url.pathname.includes("/api/")) {
    const file = url.pathname.split("/").at(-1) ?? "";
    if (file === "download.json" || file === "download.ndjson" || file === "changes.ndjson" || file === "data-version.json")
      return;
    if (url.pathname.includes("/api/edit-map")) return; // the edit-map tool is online-only (issue #176)
    // The cliff tile archive is only ever read through range requests (issue #616): the ranges
    // are answered from cached blocks, and only the missing blocks are downloaded
    if (file.endsWith(".pmtiles")) {
      event.respondWith(handlePmtilesArchive(event.request, url.pathname));
      return;
    }
    event.respondWith(handleApiFile(event.request, url.pathname));
    return;
  }

  // SvelteKit's update check must always see a fresh version.json: a cached copy makes it report
  // stale versions and the app gets stuck on an old deployment. The client fetch carries a
  // `cache-control: no-cache` request header, but a plain pass-through still consults the HTTP
  // cache (and some browsers ignore that request header): answer with a cache-bypassing network
  // fetch instead.
  if (url.pathname.endsWith("/_app/version.json")) {
    event.respondWith(
      safeFetch(event.request, { cache: "reload" }).catch(
        () => new Response(undefined, { status: 504, statusText: "version fetch failed" }),
      ),
    );
    return;
  }

  // The OAuth client-metadata document must always come live from the network: the authorization
  // server fetches and validates it on its side, so a stale cached copy makes the requested scope
  // mismatch the declared one and logins fail with "invalid_scope" (issue #231)
  if (url.pathname === CLIENT_METADATA_PATH) return;

  // Content-hashed bundles never change: answer from the cache without a request
  if (url.pathname.startsWith(IMMUTABLE_PATH)) {
    event.respondWith(handleImmutableFile(event.request));
    return;
  }

  // The remaining files (pages, static assets): fresh from the network, last cached copy offline
  event.respondWith(handleAppFile(event.request, url.pathname));
});

// The edit-map page is an advanced online-only tool: boundary files live on GitHub and the editor
// needs live Overpass/OSM access, so it is never served from, or stored in, the offline cache (issue #176)
const EDIT_MAP_PATH = resolve("/edit-map");

function isEditMapPath(pathname: string): boolean {
  return pathname === EDIT_MAP_PATH || pathname.startsWith(`${EDIT_MAP_PATH}/`);
}

// The blog is an online-only addition to the app: it is never stored in, or served from, the
// offline cache, and offline navigations to it fail instead of falling back to the SPA shell.
const BLOG_PATH = resolve("/blog");

function isBlogPath(pathname: string): boolean {
  return pathname === BLOG_PATH || pathname.startsWith(`${BLOG_PATH}/`);
}

async function handleMapTile(request: Request): Promise<Response> {
  const cache = await caches.open(MAP_TILES_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const res = await safeFetch(request);
    if (res.status === 200 && !res.headers.get("cache-control")?.includes("no-store")) {
      cache.put(request, res.clone());
      void pruneMapTiles();
    }
    return res;
  } catch {
    if (cached) return cached;
    // Report a normal HTTP error instead of throwing inside respondWith, so the
    // browser logs maplibre's standard tile failure rather than a service worker error.
    return new Response(undefined, { status: 504, statusText: "tile fetch failed" });
  }
}

// Pages and static assets. Fresh from the network when online; the last fetched copy answers offline.
// The edit-map tool and the blog are excluded beforehand: they are online-only.
async function handleAppFile(request: Request, pathname: string): Promise<Response> {
  if (import.meta.env.DEV || isEditMapPath(pathname) || isBlogPath(pathname)) {
    try {
      return await safeFetch(request);
    } catch {
      return new Response(undefined, { status: 504, statusText: "app file fetch failed" });
    }
  }
  const cache = await caches.open(APP_CACHE);
  try {
    const res = await safeFetch(request);
    if (res.ok && !res.headers.get("cache-control")?.includes("no-store")) {
      // do not await to do it in the background
      cache.put(pathname, res.clone());
    }
    return res;
  } catch {
    const cached = await cache.match(pathname);
    if (cached) return cached;
    // A page never visited online is not in the cache: answer with the cached SPA fallback
    // instead of failing, so the app boots client-side and renders the route from the local
    // SQLite dataset (issue #459). Only real navigations: an <img> must not receive HTML.
    if (request.mode === "navigate") {
      const fallback = await cache.match(resolve("/404.html"));
      if (fallback) return fallback;
    }
    return new Response(undefined, { status: 504, statusText: "app file fetch failed" });
  }
}

// Static API data: fresh from the network when online, the last fetched copy answered offline
// (issue #580). Only the per-page files visited online are stored, so the cache stays bounded.
async function handleApiFile(request: Request, pathname: string): Promise<Response> {
  const cache = await caches.open(API_CACHE);
  try {
    const res = await safeFetch(request);
    if (res.ok) {
      cache.put(pathname, res.clone());
      void pruneApiFiles();
    }
    return res;
  } catch {
    const cached = await cache.match(pathname);
    return cached ?? new Response(undefined, { status: 504, statusText: "api file fetch failed" });
  }
}

// The cliff tile archive (issue #616): ranges answered from cached blocks, see cliff-tiles.ts
async function handlePmtilesArchive(request: Request, pathname: string): Promise<Response> {
  const response = await cliffTilesRange(request, pathname, await caches.open(CLIFF_TILES_CACHE), safeFetch);
  void pruneCliffBlocks();
  return response;
}

// Content-hashed bundles never change: answered from the cache, downloaded only once
async function handleImmutableFile(request: Request): Promise<Response> {
  const cache = await caches.open(APP_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const res = await safeFetch(request);
  if (res.ok) cache.put(request, res.clone());
  return res;
}

// Topo images: cached on first download, answered from the cache afterwards. Opaque image
// responses (no-cors <img> requests) cannot be inspected, so pruning only touches the key list.
async function handleCommonsImage(request: Request): Promise<Response> {
  const cache = await caches.open(COMMONS_IMAGES_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const res = await safeFetch(request);
    if (res.ok || res.type === "opaque") {
      void cache.put(request, res.clone()).then(() => pruneCommonsImages());
    }
    return res;
  } catch {
    return new Response(undefined, { status: 504, statusText: "image fetch failed" });
  }
}

/** FIFO pruning: drops the oldest entries (only those matching `filter` when given) until `limit` * 0.8 remain */
async function pruneCacheFifo(cacheName: string, limit: number, filter?: (request: Request) => boolean) {
  const cache = await caches.open(cacheName);
  const keys = await cache.keys();
  const selected = filter ? keys.filter(filter) : keys;
  const keep = Math.floor(limit * 0.8);
  if (selected.length <= keep) return;
  // Keys are ordered by insertion time: the first ones are the oldest downloads
  for (const request of selected.slice(0, selected.length - keep)) {
    await cache.delete(request);
  }
}

/** if we're offline, fetch can return a value that is not a Response instead of throwing - and we can't pass this non-Response to respondWith, so we throw here */
async function safeFetch(request: Request, init?: RequestInit) {
  const res = await fetch(request, init);
  if (!(res instanceof Response)) {
    throw new Error("invalid response from fetch");
  }
  return res;
}
