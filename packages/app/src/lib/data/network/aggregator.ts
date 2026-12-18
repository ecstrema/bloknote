import type { BasicOsmType } from "@bloknote/common";

/**
 * Base URL of the aggregator API: the backend indexing the Atmosphere records (comments,
 * ratings, ticks, bookmarks) so every client can read the shared data without a PDS sync
 * (issue #479). Overridable at build time for self-hosted deployments.
 */
const AGGREGATOR_URL: string = import.meta.env.VITE_AGGREGATOR_URL ?? "https://openclimbing-aggregator.onrender.com/v1";

/** Shared stats of an OSM element, as served by the aggregator summary endpoint */
export interface AggregatorSummary {
  ratings: { count: number; average: number | null };
  bookmarks: { count: number };
  comments: { count: number };
  ticks: { count: number };
}

/** A comment on an OSM element, as served by the aggregator (author is a DID) */
export interface AggregatorComment {
  uri: string;
  cid: string;
  author: string;
  text: string;
  created_at: string;
}

/** A logged ascent of an OSM element, as served by the aggregator (author is a DID) */
export interface AggregatorTick {
  uri: string;
  cid: string;
  author: string;
  outcome: "send" | "attempt" | null;
  send_style: string | null;
  attempt_style: string | null;
  climbed_at: string | null;
  created_at: string;
}

/** A bookmark of an OSM element, as served by the aggregator (author is a DID) */
export interface AggregatorBookmark {
  uri: string;
  cid: string;
  author: string;
  created_at: string;
}

/** A star rating of an OSM element, as served by the aggregator (author is a DID) */
export interface AggregatorRating {
  uri: string;
  cid: string;
  author: string;
  /** Normalized rating from 0 to 120 (the `org.bloknote.osm.rating` MAX_RATING) */
  rating: number;
  created_at: string;
}

/** Result caches keyed by `type:id`: the route page, rating widget and logbook share them */
const summaryCache = new Map<string, Promise<AggregatorSummary | undefined>>();
const commentsCache = new Map<string, Promise<AggregatorComment[] | undefined>>();
const ticksCache = new Map<string, Promise<AggregatorTick[] | undefined>>();
const bookmarksCache = new Map<string, Promise<AggregatorBookmark[] | undefined>>();
const ratingsCache = new Map<string, Promise<AggregatorRating[] | undefined>>();

/**
 * Fetches the shared stats of an OSM element from the aggregator (average rating, votes,
 * ascents, comment count). Resolves undefined when the aggregator is unreachable (offline, or
 * not deployed yet): the app keeps working without it.
 */
export function fetchOsmSummary(type: BasicOsmType, id: number): Promise<AggregatorSummary | undefined> {
  const key = `${type}:${id}`;
  let promise = summaryCache.get(key);
  if (!promise) {
    promise = fetch(`${AGGREGATOR_URL}/osm/${type}/${id}`)
      .then((res) => (res.ok ? (res.json() as Promise<AggregatorSummary>) : undefined))
      .catch(() => undefined);
    summaryCache.set(key, promise);
  }
  return promise;
}

/** Fetches the community comments of an OSM element from the aggregator, same semantics as {@linkcode fetchOsmSummary} */
export function fetchOsmComments(type: BasicOsmType, id: number): Promise<AggregatorComment[] | undefined> {
  const key = `${type}:${id}`;
  let promise = commentsCache.get(key);
  if (!promise) {
    promise = fetch(`${AGGREGATOR_URL}/osm/${type}/${id}/comments`)
      .then((res) => (res.ok ? (res.json() as Promise<AggregatorComment[]>) : undefined))
      .catch(() => undefined);
    commentsCache.set(key, promise);
  }
  return promise;
}

/** Fetches the community ascents of an OSM element from the aggregator, same semantics as {@linkcode fetchOsmSummary} */
export function fetchOsmTicks(type: BasicOsmType, id: number): Promise<AggregatorTick[] | undefined> {
  const key = `${type}:${id}`;
  let promise = ticksCache.get(key);
  if (!promise) {
    promise = fetch(`${AGGREGATOR_URL}/osm/${type}/${id}/ticks`)
      .then((res) => (res.ok ? (res.json() as Promise<AggregatorTick[]>) : undefined))
      .catch(() => undefined);
    ticksCache.set(key, promise);
  }
  return promise;
}

/** Fetches the community bookmarks of an OSM element from the aggregator, same semantics as {@linkcode fetchOsmSummary} */
export function fetchOsmBookmarks(type: BasicOsmType, id: number): Promise<AggregatorBookmark[] | undefined> {
  const key = `${type}:${id}`;
  let promise = bookmarksCache.get(key);
  if (!promise) {
    promise = fetch(`${AGGREGATOR_URL}/osm/${type}/${id}/bookmarks`)
      .then((res) => (res.ok ? (res.json() as Promise<AggregatorBookmark[]>) : undefined))
      .catch(() => undefined);
    bookmarksCache.set(key, promise);
  }
  return promise;
}

/** Fetches the community star ratings of an OSM element, same semantics as {@linkcode fetchOsmSummary} */
export function fetchOsmRatings(type: BasicOsmType, id: number): Promise<AggregatorRating[] | undefined> {
  const key = `${type}:${id}`;
  let promise = ratingsCache.get(key);
  if (!promise) {
    promise = fetch(`${AGGREGATOR_URL}/osm/${type}/${id}/ratings`)
      .then((res) => (res.ok ? (res.json() as Promise<AggregatorRating[]>) : undefined))
      .catch(() => undefined);
    ratingsCache.set(key, promise);
  }
  return promise;
}

/** A pending report of a community comment, as served by the aggregator admin API (issue #688):
 * a snapshot of the comment at reporting time */
export interface AggregatorReport {
  id: number;
  uri: string;
  author: string;
  text: string;
  osm_type: "node" | "way" | "relation";
  osm_id: number;
  reporter: string | null;
  reason: string | null;
  created_at: string;
}

export interface AggregatorModeration {
  comments: { uri: string; hidden_at: string }[];
  authors: { did: string; hidden_at: string }[];
}

/** Either a comment uri or an author did: the moderation endpoints accept exactly one */
export type ModerationTarget = { uri: string } | { did: string };

/** Sends a report about a community comment to the aggregator (issue #688). Reports may be
 * anonymous; the same reporter cannot report the same comment twice. Resolves false when the
 * aggregator is unreachable or the comment does not exist anymore. */
export function reportComment(uri: string, reason?: string, reporter?: string): Promise<boolean> {
  return fetch(`${AGGREGATOR_URL}/comment-reports`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ uri, reason: reason?.trim() || undefined, reporter }),
  })
    .then((res) => res.ok)
    .catch(() => false);
}

/** The authenticated admin calls of the moderation API (issue #688), used by the /admin page */
async function adminFetch<T>(token: string, path: string, body?: unknown): Promise<T | undefined> {
  const res = await fetch(`${AGGREGATOR_URL}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(res.status === 401 ? "Invalid admin token" : `Request failed (${res.status})`);
  return res.status === 204 ? undefined : ((await res.json()) as T);
}

export function fetchModeration(token: string): Promise<AggregatorModeration | undefined> {
  return adminFetch(token, "/admin/moderation");
}

export function fetchReports(token: string): Promise<AggregatorReport[] | undefined> {
  return adminFetch<AggregatorReport[]>(token, "/admin/moderation/reports");
}

export function moderate(token: string, action: "hide" | "unhide", target: ModerationTarget): Promise<void> {
  return adminFetch(token, `/admin/moderation/${action}`, target).then(() => undefined);
}

export function resolveReport(token: string, id: number): Promise<void> {
  return adminFetch(token, "/admin/moderation/reports/resolve", { id }).then(() => undefined);
}

const ticksBatchCache = new Map<string, Promise<AggregatorTick[] | undefined>>();

/**
 * Fetches the community ascents of several OSM subjects with a single request (issue #574): the
 * activity tab of an area aggregates the ticks of its member routes. Same semantics as
 * {@linkcode fetchOsmSummary}: resolves undefined when the aggregator is unreachable.
 */
export function fetchOsmTicksBatch(subjects: { type: BasicOsmType; id: number }[]): Promise<AggregatorTick[] | undefined> {
  if (subjects.length === 0) return Promise.resolve([]);
  const key = [...new Set(subjects.map((s) => `${s.type}:${s.id}`))].sort().join(",");
  let promise = ticksBatchCache.get(key);
  if (!promise) {
    promise = fetch(`${AGGREGATOR_URL}/osm/ticks-batch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        subjects: [...new Set(subjects.map((s) => `${s.type}:${s.id}`))].map((s) => {
          const [type, id] = s.split(":");
          return { type, id: Number(id) };
        }),
      }),
    })
      .then((res) => (res.ok ? (res.json() as Promise<AggregatorTick[]>) : undefined))
      .catch(() => undefined);
    ticksBatchCache.set(key, promise);
  }
  return promise;
}

/** The endpoint caps a batched author lookup at 500 DIDs (issue #596) */
const AUTHORS_CHUNK = 500;

/**
 * The subset of the given DIDs that authored at least one Bloknote record (issue #596), used to
 * intersect the user's Bluesky follows with the indexed authors. Larger lists are looked up in
 * chunks of the endpoint's cap. Same semantics as {@linkcode fetchOsmSummary}: resolves undefined
 * when the aggregator is unreachable (offline, or not deployed yet).
 */
export async function fetchBloknoteAuthors(dids: string[]): Promise<string[] | undefined> {
  const unique = [...new Set(dids)];
  const found: string[] = [];
  for (let start = 0; start < unique.length; start += AUTHORS_CHUNK) {
    const chunk = unique.slice(start, start + AUTHORS_CHUNK);
    const authors = await fetch(`${AGGREGATOR_URL}/authors?dids=${encodeURIComponent(chunk.join(","))}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ authors: string[] }>).then((data) => data.authors) : undefined))
      .catch(() => undefined);
    if (!authors) return undefined;
    found.push(...authors);
  }
  return found;
}

