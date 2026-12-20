import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzip as gzipCallback, type InputType } from "node:zlib";
import { promisify } from "node:util";

const gzip = promisify(gzipCallback);

/**
 * Packs prerendered world pages into per-continent archives (see `src/lib/data/packed-world-pages.ts`,
 * issue #701): `<continent>.pack` is a concatenation of per-page gzip members, `<continent>.json`
 * maps each page path to its [offset, compressed length] inside the archive. Only the pages are
 * packed — the caller decides which, via `isPackedWorldPageFile`.
 */

/** Runs async tasks with limited concurrency, returning their results in order */
async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index]!);
      }
    }),
  );
  return results;
}

class WorldPagesPacker {
  #dest: string;
  #streams = new Map<string, WriteStream>();
  #offsets = new Map<string, number>();
  #entries = new Map<string, Record<string, [number, number]>>();

  constructor(dest: string) {
    mkdirSync(dest, { recursive: true });
    this.#dest = dest;
  }

  /** Appends one gzip member to its continent archive and records the byte range in the index */
  write(file: string, compressed: Buffer): void {
    const continent = file.split("/")[1]!;
    let stream = this.#streams.get(continent);
    if (!stream) {
      stream = createWriteStream(join(this.#dest, `${continent}.pack`));
      this.#streams.set(continent, stream);
      this.#offsets.set(continent, 0);
    }
    const offset = this.#offsets.get(continent)!;
    stream.write(compressed);
    this.#offsets.set(continent, offset + compressed.length);
    let entries = this.#entries.get(continent);
    if (!entries) this.#entries.set(continent, (entries = {}));
    entries[file.slice("world/".length)] = [offset, compressed.length];
  }

  async finish(): Promise<void> {
    await Promise.all(
      [...this.#streams].map(
        ([, stream]) =>
          new Promise<void>((resolve, reject) =>
            stream.end((error: Error | null) => (error ? reject(error) : resolve())),
          ),
      ),
    );
    await Promise.all(
      [...this.#entries].map(([continent, entries]) =>
        writeFile(join(this.#dest, `${continent}.json`), JSON.stringify(entries)),
      ),
    );
  }
}

/**
 * Packs the given prerendered page paths (relative to `sourceDir`, like `world/europe/...`) into
 * `dest`. Pages are gzip-compressed in ordered batches on the zlib thread pool, then appended
 * sequentially so the recorded offsets stay in file order.
 */
export async function packWorldPages(files: string[], sourceDir: string, dest: string, batchSize = 512): Promise<number> {
  const packer = new WorldPagesPacker(dest);
  for (let start = 0; start < files.length; start += batchSize) {
    const batch = files.slice(start, start + batchSize);
    const compressed = await mapPool(batch, 8, async (file) => gzip(await readFile(join(sourceDir, file)) as InputType));
    for (const [index, data] of compressed.entries()) packer.write(batch[index]!, data as Buffer);
  }
  await packer.finish();
  return files.length;
}