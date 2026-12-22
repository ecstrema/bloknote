import type { OsmFeature } from "osm-api";

/** A pending change as stored: slug, element before the first edit, element now (undefined: none) */
type StoredChange = [slug: string, initial: OsmFeature | undefined, final: OsmFeature | undefined];
/** A move as stored: current slug, original slug, element (issue #728) */
type StoredMove = [slug: string, from: string, feature: OsmFeature];

export interface StoredPendingEdits {
  changes: StoredChange[];
  moves: StoredMove[];
}

/** The pending edits as kept in localStorage, shared by the tabs (issues #177, #728) */
export function serializePendingEdits(
  changes: Iterable<[string, { initial: OsmFeature | undefined; final: OsmFeature | undefined }]>,
  moves: Iterable<[string, { from: string; feature: OsmFeature }]>,
): string {
  return JSON.stringify({
    changes: [...changes].map(([slug, { initial, final }]) => [slug, initial ?? null, final ?? null]),
    moves: [...moves].map(([slug, { from, feature }]) => [slug, from, feature]),
  });
}

const isChange = (entry: unknown): entry is unknown[] =>
  Array.isArray(entry) && entry.length === 3 && typeof entry[0] === "string" && !!(entry[1] || entry[2]);

const isMove = (entry: unknown): entry is StoredMove =>
  Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string" && !!entry[2];

/**
 * Reads the stored pending edits. The list of `[slug, { initial, final }]` entries earlier
 * versions wrote is ignored: it was never read back (issue #728), and may hold the edits that
 * restored form fields made up (issue #727).
 */
export function parsePendingEdits(raw: string | null): StoredPendingEdits | undefined {
  let stored: { changes?: unknown; moves?: unknown } | null;
  try {
    stored = JSON.parse(raw ?? "null");
  } catch {
    return undefined;
  }
  if (!stored || !Array.isArray(stored.changes)) return undefined;
  return {
    changes: stored.changes
      .filter(isChange)
      .map(([slug, initial, final]) => [slug as string, (initial ?? undefined) as OsmFeature | undefined, (final ?? undefined) as OsmFeature | undefined]),
    moves: Array.isArray(stored.moves) ? stored.moves.filter(isMove) : [],
  };
}
