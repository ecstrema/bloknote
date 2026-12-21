// The worldwide cliff tile archive (issue #616) is far too big to be cached whole: the PMTiles
// reader asks for byte ranges, which are answered from fixed-size blocks cached on first use. Only
// the runs of missing blocks are downloaded. The block keys carry the archive version (its etag),
// so blocks of two deployments never mix: a new version found online drops the blocks of the
// previous one, and the PMTiles reader, which pins the etag, reloads its header on the change.

export const CLIFF_BLOCK_SIZE = 32 * 1024;

type BlockCache = Pick<Cache, "match" | "put" | "keys" | "delete">;

const failed = () => new Response(undefined, { status: 504, statusText: "cliff tiles fetch failed" });

/** Contiguous runs of block indices: one range request each */
function runsOf(indices: number[]): [number, number][] {
  const runs: [number, number][] = [];
  for (const index of indices) {
    const run = runs.at(-1);
    if (run && run[1] === index - 1) run[1] = index;
    else runs.push([index, index]);
  }
  return runs;
}

export async function cliffTilesRange(
  request: Request,
  pathname: string,
  cache: BlockCache,
  fetchRange: (request: Request) => Promise<Response>,
): Promise<Response> {
  const match = /bytes=(\d+)-(\d+)/.exec(request.headers.get("range") ?? "");
  if (!match) return fetchRange(request).catch(failed);
  const [start, end] = [Number(match[1]), Number(match[2])];
  const [first, last] = [Math.floor(start / CLIFF_BLOCK_SIZE), Math.floor(end / CLIFF_BLOCK_SIZE)];
  // The archive version (its etag) and its total size, from the last download
  const versionKey = `${pathname}?version`;
  const versionEntry = await cache.match(versionKey);
  let version = (await versionEntry?.text()) ?? "";
  let size = versionEntry?.headers.get("x-size") ?? "*";
  const blockKey = (index: number) => `${pathname}?v=${encodeURIComponent(version)}&block=${index}`;

  let blocks: (ArrayBuffer | undefined)[] = [];
  // Two downloads at most: the second one runs when the first revealed a new version
  for (let round = 0; ; round++) {
    blocks = await Promise.all(
      Array.from({ length: last - first + 1 }, async (_, i) => (await cache.match(blockKey(first + i)))?.arrayBuffer()),
    );
    const missing = blocks.flatMap((block, i) => (block ? [] : [first + i]));
    if (!missing.length) break;
    if (round === 2) return failed();
    const fetched = { version: "", size: "*", runs: [] as [number, ArrayBuffer][] };
    try {
      for (const [from, to] of runsOf(missing)) {
        const range = `bytes=${from * CLIFF_BLOCK_SIZE}-${(to + 1) * CLIFF_BLOCK_SIZE - 1}`;
        const res = await fetchRange(new Request(new URL(pathname, request.url), { headers: { range } }));
        if (res.status !== 206) return failed();
        fetched.version = res.headers.get("etag") ?? res.headers.get("last-modified") ?? "";
        fetched.size = res.headers.get("content-range")?.split("/")[1] ?? "*";
        fetched.runs.push([from, await res.arrayBuffer()]);
      }
    } catch {
      // Offline: the tiles of the viewport stay hidden until a visit online
      return failed();
    }
    if (fetched.version !== version || !versionEntry) {
      // A new deployment: drop the blocks of the previous archive and start over with this one
      for (const key of await cache.keys()) {
        if (new URL(key.url).pathname === pathname) await cache.delete(key);
      }
      ({ version, size } = fetched);
      await cache.put(versionKey, new Response(version, { headers: { "x-size": size } }));
    }
    for (const [from, buffer] of fetched.runs) {
      for (let offset = 0; offset < buffer.byteLength; offset += CLIFF_BLOCK_SIZE) {
        const block = buffer.slice(offset, offset + CLIFF_BLOCK_SIZE);
        await cache.put(blockKey(from + offset / CLIFF_BLOCK_SIZE), new Response(block));
      }
    }
  }

  const joined = new Uint8Array(blocks.reduce((total, block) => total + block!.byteLength, 0));
  blocks.reduce((offset, block) => (joined.set(new Uint8Array(block!), offset), offset + block!.byteLength), 0);
  const base = first * CLIFF_BLOCK_SIZE;
  const stop = Math.min(end, base + joined.byteLength - 1);
  if (start > stop) return new Response(undefined, { status: 416, statusText: "range not satisfiable" });
  return new Response(joined.slice(start - base, stop - base + 1), {
    status: 206,
    headers: {
      "content-range": `bytes ${start}-${stop}/${size}`,
      "content-length": String(stop - start + 1),
      ...(version ? { etag: version } : {}),
    },
  });
}
