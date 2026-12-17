import { browser } from "$app/env";
import { localDb } from "./db/local-db.svelte.js";
import { commonsImageKey, normalizeCommonsTitle } from "../components/topo/topo-helpers.js";

/**
 * Offline storage accounting and Wikimedia Commons image downloading (issue #579). The sizes come
 * from the Cache Storage of the service worker (packages/app/src/service-worker) plus the storage
 * estimate of the browser; images are downloaded through the service worker, which keeps them in
 * its dedicated Commons cache across app and dataset updates.
 */

const APP_CACHE = "app-v1";
const MAP_TILES_CACHE = "map-tiles-v1";
const COMMONS_IMAGES_CACHE = "commons-images-v1";

export interface StorageUsage {
  /** The app shell itself, without the map tiles (issue #603) */
  app: number;
  /** The cached map tiles, which grow with the map navigation (issue #603) */
  tiles: number;
  /** The SQLite climbing dataset (everything else the browser stores) */
  data: number;
  /** The downloaded Commons images */
  images: number;
  /** What is still available before the browser quota is reached */
  rest: number;
}

/** Sum of the body sizes of one cache, best effort: opaque cross-origin responses report nothing */
async function cacheBytes(name: string): Promise<number> {
  try {
    const cache = await caches.open(name);
    const responses = await Promise.all((await cache.keys()).map((request) => cache.match(request)));
    let size = 0;
    for (const response of responses) {
      if (!response) continue;
      const length = Number(response.headers.get("content-length"));
      size += Number.isInteger(length) && length > 0 ? length : (await response.blob()).size;
    }
    return size;
  } catch {
    return 0;
  }
}

export async function getStorageUsage(): Promise<StorageUsage | undefined> {
  if (!browser || !navigator.storage?.estimate) return undefined;
  const [pages, tiles, images, estimate] = await Promise.all([
    cacheBytes(APP_CACHE),
    cacheBytes(MAP_TILES_CACHE),
    cacheBytes(COMMONS_IMAGES_CACHE),
    navigator.storage.estimate(),
  ]);
  const used = estimate.usage ?? pages + tiles + images;
  return {
    app: pages,
    tiles,
    images,
    data: Math.max(0, used - pages - tiles - images),
    rest: Math.max(0, (estimate.quota ?? 0) - used),
  };
}

export interface OfflineImage {
  title: string;
  /** The URL the image viewer loads (Special:FilePath at the full width) */
  url: string;
}

/** Collects the unique Wikimedia Commons images referenced in the subtree of `slug` (issue #579) */
export async function collectSubtreeImages(slug: string): Promise<OfflineImage[]> {
  if (!localDb.ready) return [];
  // Only the image tag values are read (issue #600): streaming the whole subtree would hit the
  // 2000-element cap and undercount the images of big regions like Europe
  const values = await localDb.getSubtreeImageTags(slug);
  const images = new Map<string, OfflineImage>();
  for (const value of values) {
    // Bare upload.wikimedia.org or foreign URLs cannot be mapped to a cacheable FilePath URL
    if (/^https?:\/\//i.test(value)) continue;
    const title = normalizeCommonsTitle(value).replace(/^(file|image):/i, "").trim();
    if (!title || images.has(title.toLowerCase())) continue;
    images.set(title.toLowerCase(), {
      title,
      url: `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(title)}?width=1600`,
    });
  }
  return await resolveThumbUrls([...images.values()]);
}

const COMMONS_API_BATCH = 50;

/**
 * Resolves the direct upload.wikimedia.org URL of every image through the Commons API (issue #602):
 * uploads are cached by the service worker under their own URL, whose content-length is readable,
 * so the Images category measures what was actually downloaded instead of counting it in the
 * dataset. Falls back to the Special:FilePath URL when the resolution fails (e.g. offline).
 */
async function resolveThumbUrls(images: OfflineImage[]): Promise<OfflineImage[]> {
  const resolved: OfflineImage[] = [];
  for (let start = 0; start < images.length; start += COMMONS_API_BATCH) {
    const batch = images.slice(start, start + COMMONS_API_BATCH);
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      origin: "*",
      prop: "imageinfo",
      iiprop: "url",
      iiurlwidth: "1600",
      titles: batch.map((image) => `File:${image.title}`).join("|"),
    });
    try {
      const response = await fetch(`https://commons.wikimedia.org/w/api.php?${params}`, { cache: "no-store" });
      if (!response.ok) throw new Error(`Commons API error ${response.status}`);
      const data = (await response.json()) as {
        query?: { pages?: Record<string, { title?: string; imageinfo?: { thumburl?: string }[] }> };
      };
      const thumbs = new Map(
        Object.values(data.query?.pages ?? {})
          .filter((page) => page.imageinfo?.[0]?.thumburl && page.title)
          .map((page) => [commonsImageKey(page.title!), page.imageinfo![0]!.thumburl!]),
      );
      for (const image of batch) {
        resolved.push({ ...image, url: thumbs.get(commonsImageKey(`File:${image.title}`)) ?? image.url });
      }
    } catch {
      resolved.push(...batch);
    }
  }
  return resolved;
}

/** URLs of the images already stored in the Commons cache of the service worker */
export async function offlineImageUrls(): Promise<Set<string>> {
  try {
    const cache = await caches.open(COMMONS_IMAGES_CACHE);
    return new Set((await cache.keys()).map((request) => request.url));
  } catch {
    return new Set();
  }
}

/** Wikimedia asks heavy clients to stay well under ~200 requests per second (API guidelines):
 *  at most 5 image downloads started per second, across all the parallel workers (issue #600).
 *  Bulk downloads of thousands of images at a higher rate get throttled and fail in batches
 *  (issue #613) */
const CONCURRENCY = 2;
const MAX_PER_SECOND = 5;
/** Start times of the last second, shared by the workers */
const started: number[] = [];

async function acquireStart(): Promise<void> {
  for (;;) {
    const now = Date.now();
    while (started.length > 0 && now - started[0]! >= 1000) started.shift();
    if (started.length < MAX_PER_SECOND) {
      started.push(now);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, started[0]! + 1000 - now));
  }
}

/**
 * Fetches the images so the service worker caches them. Resolves the number of failures; the
 * successfully downloaded ones are answered offline from the Commons cache from now on.
 */
export async function downloadImages(
  images: OfflineImage[],
  onProgress: (done: number, total: number) => void,
): Promise<number> {
  let done = 0;
  let failed = 0;
  const queue = [...images];
  const worker = async () => {
    while (queue.length > 0) {
      const image = queue.shift();
      if (!image) return;
      await acquireStart();
      try {
        // upload.wikimedia.org serves CORS headers, so the response stays readable and the service
        // worker caches it under its own URL, content-length included (issue #602)
        const response = await fetch(image.url);
        if (!response.ok) failed++;
      } catch {
        // Special:FilePath fallback URLs redirect cross-origin without CORS headers (issue #586):
        // a no-cors request still reaches the service worker cache
        try {
          await fetch(image.url, { mode: "no-cors" });
        } catch {
          failed++;
        }
      }
      done++;
      onProgress(done, images.length);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  return failed;
}

/** Human-readable byte size, like "1.2 GB" */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = -1;
  do {
    value /= 1024;
    unit++;
  } while (value >= 1024 && unit < units.length - 1);
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[unit]}`;
}
