import { describe, expect, it } from "vitest";
import { CLIFF_BLOCK_SIZE, cliffTilesRange } from "./cliff-tiles.js";

const URL_BASE = "https://example.org";
const PATH = "/api/world/cliffs.pmtiles";

/** Cache API stand-in: responses stored as bytes, keyed by url */
function fakeCache() {
  const entries = new Map<string, { body: ArrayBuffer; headers: Headers }>();
  const url = (key: RequestInfo | URL) => new URL(String(key instanceof Request ? key.url : key), URL_BASE).href;
  return {
    entries,
    async match(key: RequestInfo | URL) {
      const entry = entries.get(url(key));
      return entry && new Response(entry.body.slice(0), { headers: entry.headers });
    },
    async put(key: RequestInfo | URL, response: Response) {
      entries.set(url(key), { body: await response.arrayBuffer(), headers: response.headers });
    },
    async keys() {
      return [...entries.keys()].map((key) => new Request(key));
    },
    async delete(key: RequestInfo | URL) {
      return entries.delete(url(key));
    },
  } as unknown as Cache & { entries: typeof entries };
}

/** A static host answering range requests over `archive` with the given etag */
function host(archive: Uint8Array, etag: string) {
  const ranges: string[] = [];
  const fetch = async (request: Request) => {
    const [, from, to] = /bytes=(\d+)-(\d+)/.exec(request.headers.get("range")!)!.map(Number);
    const stop = Math.min(to!, archive.length - 1);
    ranges.push(`${from}-${stop}`);
    return new Response(archive.slice(from, stop + 1), {
      status: 206,
      headers: { etag, "content-range": `bytes ${from}-${stop}/${archive.length}` },
    });
  };
  return { fetch, ranges };
}

const archiveOf = (length: number, seed: number) => Uint8Array.from({ length }, (_, i) => (i * 7 + seed) % 251);
const rangeRequest = (from: number, to: number) => new Request(`${URL_BASE}${PATH}`, { headers: { range: `bytes=${from}-${to}` } });
const bytes = async (response: Response) => new Uint8Array(await response.arrayBuffer());

describe("cliff tile ranges", () => {
  const archive = archiveOf(CLIFF_BLOCK_SIZE * 5 + 100, 1);

  it("answers ranges from cached blocks and only downloads the missing ones", async () => {
    const cache = fakeCache();
    const { fetch, ranges } = host(archive, '"a"');
    const first = await cliffTilesRange(rangeRequest(10, 16_393), PATH, cache, fetch);
    expect(first.status).toBe(206);
    expect(first.headers.get("etag")).toBe('"a"');
    expect(first.headers.get("content-range")).toBe(`bytes 10-16393/${archive.length}`);
    expect(await bytes(first)).toEqual(archive.slice(10, 16_394));
    expect(ranges).toEqual([`0-${CLIFF_BLOCK_SIZE - 1}`]);

    // Spanning blocks 0 (cached) to 2: only blocks 1 and 2 are downloaded, in one request
    const second = await cliffTilesRange(rangeRequest(100, CLIFF_BLOCK_SIZE * 2 + 5), PATH, cache, fetch);
    expect(await bytes(second)).toEqual(archive.slice(100, CLIFF_BLOCK_SIZE * 2 + 6));
    expect(ranges.slice(1)).toEqual([`${CLIFF_BLOCK_SIZE}-${CLIFF_BLOCK_SIZE * 3 - 1}`]);

    // Fully cached: no request at all, even offline
    const offline = await cliffTilesRange(rangeRequest(5, 50), PATH, cache, () => Promise.reject(new Error("offline")));
    expect(await bytes(offline)).toEqual(archive.slice(5, 51));
  });

  it("clips the last block to the end of the archive", async () => {
    const { fetch } = host(archive, '"a"');
    const response = await cliffTilesRange(rangeRequest(archive.length - 50, archive.length + 1000), PATH, fakeCache(), fetch);
    expect(await bytes(response)).toEqual(archive.slice(archive.length - 50));
  });

  it("drops the blocks of a previous deployment instead of mixing versions", async () => {
    const cache = fakeCache();
    await cliffTilesRange(rangeRequest(0, 10), PATH, cache, host(archive, '"a"').fetch);
    const next = archiveOf(archive.length, 2);
    // Block 1 is missing: its download reveals the new version, so block 0 is downloaded again
    const response = await cliffTilesRange(rangeRequest(0, CLIFF_BLOCK_SIZE + 10), PATH, cache, host(next, '"b"').fetch);
    expect(response.headers.get("etag")).toBe('"b"');
    expect(await bytes(response)).toEqual(next.slice(0, CLIFF_BLOCK_SIZE + 11));
    expect([...cache.entries.keys()].some((key) => key.includes(encodeURIComponent('"a"')))).toBe(false);
  });

  it("fails like a network error when offline and not cached", async () => {
    const response = await cliffTilesRange(rangeRequest(0, 10), PATH, fakeCache(), () => Promise.reject(new Error("offline")));
    expect(response.status).toBe(504);
  });
});
