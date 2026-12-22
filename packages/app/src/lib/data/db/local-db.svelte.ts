import { browser, version } from "$app/env";
import { apiUrl } from "../network/api-url";
import { datasetVersion } from "../network/data-update.js";
import { settings } from "../settings.svelte";
import type { DataJSON } from "@bloknote/common";
import type { OsmFeature } from "osm-api";
import type { SectorStats } from "@bloknote/osm-climbing";
import type { DiagnosticStatus, GlobalDiagnosticsResult } from "#lib/data/parse/diagnostics.js";
import type {
  LocalEdit,
  DbRequest,
  DbResponse,
  MapElementFeatureCollection,
  NearbyCandidate,
  OsmRefEntry,
  SearchFilters,
  TickRouteMatch,
  TopLevelPoint,
  ViewportBbox,
} from "./types";
import { createDbTransport, type DbTransport } from "./db-transport";
import { invalidateStatBars } from "#lib/data/stat-bars-cache.js";
import { getParentSlug } from "#lib/helpers/slug.js";

type LocalDbStatus = "unknown" | "empty" | "downloading" | "ready" | "error";

/** Days after which the user is explicitly prompted to refresh an ageing dataset */
export const DATA_STALE_AFTER_DAYS = 7;

type DistributiveOmit<T, K extends keyof any> = T extends unknown ? Omit<T, K> : never;

export interface FilterSearch {
  next(): Promise<boolean>;
  cancel(): void;
}

/** Marks that this browser has a local database and records its dataset version. */
const MARKER_KEY = "bloknote:db-version";

/** The whole dataset in SQLite (FTS5) in a worker, in the browser's private file storage when available. */
class LocalDb {
  status = $state<LocalDbStatus>("unknown");
  /** The message of the last failed init or build, shown by the manual download actions (issue #705) */
  lastError = $state<string>();
  /** False when the database lives in memory only, and would be lost on reload */
  persistent = $state(true);
  /** Whether the browser could actually use OPFS, reported by the database worker */
  opfsAvailable = $state(false);
  /** True when a visited page showed that OSM has newer data than the downloaded dataset */
  upstreamChanged = $state(false);
  /** Bytes downloaded so far, and the total when the server tells it */
  loaded = $state(0);
  total = $state<number>();
  /** Whether loaded/total currently refers to the download or to the parsing/insertion */
  phase = $state<"download" | "parsing">("download");
  #subtreeStats = new Map<string, { stats: SectorStats; children: Record<string, SectorStats> }>();
  #gradeUsage: Record<string, number> | undefined;

  private transport?: DbTransport;
  private nextId = 0;
  private pending = new Map<number, { resolve: (r: DbResponse) => void; reject: (e: Error) => void }>();
  private initPromise?: Promise<void>;
  private searches = new Map<number, (slugs: string[]) => void>();

  get ready(): boolean {
    return this.status === "ready";
  }

  /**
   * The pending OSM edits, registered by OsmUser which owns them: the database only ever holds
   * the dataset plus exactly these edits
   */
  pendingEdits: () => LocalEdit[] = () => [];

  /**
   * Puts the dataset back under every local edit, then applies the pending ones. Runs before the
   * database is announced ready (opened, downloaded, refreshed), so no read sees an edit that
   * is no longer pending, nor misses one that a reload or a dataset update dropped.
   */
  async syncLocalEdits(): Promise<void> {
    try {
      const { slugs } = await this.send({ type: "syncLocalEdits", edits: this.pendingEdits() }, "localEditsSynced");
      for (const slug of slugs) this.#invalidateSubtreeStats(slug);
      if (slugs.length > 0) this.#gradeUsage = undefined;
    } catch (err) {
      console.error("Failed to sync the pending edits into the local database:", err);
    }
  }

  /** Makes pushed edits the new dataset rows, until the next dataset update brings them */
  async acceptLocalEdits(edits: LocalEdit[]): Promise<void> {
    await this.init();
    if (!(await this.whenReady())) return;
    const { slugs } = await this.send({ type: "acceptLocalEdits", edits }, "localEditsSynced");
    for (const slug of slugs) this.#invalidateSubtreeStats(slug);
    this.#gradeUsage = undefined;
  }

  private send<T extends DbResponse["type"]>(
    req: DistributiveOmit<DbRequest, "id">,
    _expected?: T,
  ): Promise<Extract<DbResponse, { type: T }>> {
    this.transport ??= this.createTransport();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (r: DbResponse) => void, reject });
      // Requests can carry reactive proxies straight from the app tree (e.g. upsertElement
      // mirroring a locally created route): proxies cannot be structured-cloned into the
      // worker, so they are deep-unwrapped here first, otherwise postMessage throws
      // "Proxy object could not be cloned" and the element never reaches the database
      this.transport!.postMessage($state.snapshot({ ...req, id }));
    });
  }

  private createTransport(): DbTransport {
    const transport = createDbTransport();
    transport.onmessage = (event: MessageEvent<DbResponse>) => {
      if (event.data.type === "progress") {
        this.loaded = event.data.loaded;
        this.total = event.data.total;
        this.phase = event.data.phase ?? "download";
        return;
      }
      if (event.data.type === "matchBatch") {
        this.searches.get(event.data.searchId)?.(event.data.slugs);
        return;
      }
      const entry = this.pending.get(event.data.id);
      if (!entry) return;
      this.pending.delete(event.data.id);
      if (event.data.type === "error") entry.reject(new Error(event.data.message));
      else entry.resolve(event.data);
    };
    return transport;
  }

  /** True when a previous visit stored a local database version marker */
  get hasMarker(): boolean {
    return browser && localStorage.getItem(MARKER_KEY) !== null;
  }

  get dataVersion(): string | undefined {
    return browser ? (localStorage.getItem(MARKER_KEY) ?? undefined) : undefined;
  }

  /** Days since the downloaded dataset version, when the version marker starts with a date (YYYYMMDD;
   * in dev a generation time is appended to make same-day rebuilds detectable) */
  get dataAgeDays(): number | undefined {
    const version = this.dataVersion;
    if (!version || !/^\d{8}/.test(version)) return undefined;
    const date = new Date(
      Date.UTC(Number(version.slice(0, 4)), Number(version.slice(4, 6)) - 1, Number(version.slice(6, 8))),
    );
    return Math.floor((Date.now() - date.getTime()) / 86_400_000);
  }

  /** Called when a visited page turned out to have newer data upstream than the local dataset */
  markUpstreamChanged(): void {
    this.upstreamChanged = true;
  }

  /** Another tab finished downloading or refreshing the shared database: re-check its status */
  recheck(): void {
    if (this.status === "downloading") return; // this tab has its own build in flight
    this.initPromise = undefined;
    void this.init();
  }

  /** Opens the database and checks whether it holds the current data. Safe to call repeatedly. */
  init(): Promise<void> {
    if (!browser) return Promise.resolve();
    this.initPromise ??= this.send(
      // lowData caps the SQLite page cache in the worker (issue #518)
      { type: "status", version: this.dataVersion ?? version, lowData: settings.lowData },
      "status",
    )
      .then(async (res) => {
        this.persistent = res.persistent;
        this.opfsAvailable = res.opfsUsable;
        if (res.ready || res.hasData) await this.syncLocalEdits();
        // Offline, a populated database is always better than nothing (issue #580): serve the
        // possibly stale dataset, the data-age banner asks for a refresh once back online.
        // Only a database without any data invalidates the marker: removing it on a mere version
        // mismatch used to cascade into every other tab destroying its shared database through
        // the storage listener, losing the whole dataset until the next online visit.
        this.status = res.ready || (res.hasData && !navigator.onLine) ? "ready" : "empty";
        if (!res.ready && !res.hasData) localStorage.removeItem(MARKER_KEY);
      })
      .catch((err) => {
        console.error("Local database unavailable:", err);
        // Surfaced by the manual download actions: a click that silently returned to the same
        // button looked like nothing happened (issue #705)
        this.lastError = err instanceof Error ? err.message : String(err);
        this.status = "error";
        // A later retry must re-open the database: the memoized init would keep reporting the
        // stale failure forever
        this.initPromise = undefined;
      });
    return this.initPromise;
  }

  /**
   * Resolves the dataset download from data-version.json: NDJSON when published (issue #518),
   * otherwise the legacy single-blob download.json. The published incremental changeset
   * (issue #692) travels along: the worker applies it instead of the full download when the
   * local dataset is exactly the version it was computed from.
   */
  async #datasetDownload(): Promise<{
    version: string;
    url: string;
    bytes?: number;
    fallbackUrl?: string;
    changes?: { from: string; url: string; bytes?: number };
  }> {
    try {
      const res = await fetch(apiUrl("", "data-version.json"), { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as {
          version: number;
          bytes?: number;
          ndjson_bytes?: number;
          changes?: { from: number; bytes?: number };
        };
        const changes =
          data.changes && typeof data.changes.from === "number"
            ? { from: String(data.changes.from), url: apiUrl("", "changes.ndjson"), bytes: data.changes.bytes }
            : undefined;
        // Prefer the NDJSON dataset (issue #518): the worker parses and inserts it as the stream
        // arrives, instead of materializing the whole ~44 MB JSON document in memory
        if (typeof data.ndjson_bytes === "number" && data.ndjson_bytes > 0) {
          return {
            version: datasetVersion(data),
            url: apiUrl("", "download.ndjson"),
            bytes: data.ndjson_bytes,
            fallbackUrl: apiUrl("", "download.json"),
            changes,
          };
        }
        return { version: datasetVersion(data), url: apiUrl("", "download.json"), bytes: data.bytes, changes };
      }
    } catch {
      // Fall through to the legacy dataset when the published version cannot be fetched
    }
    return { version: "unknown", url: apiUrl("", "download.json") };
  }

  /** Downloads the whole dataset once and stores it. */
  async download(): Promise<void> {
    await this.init();
    if (this.status === "downloading" || this.status === "ready" || this.status === "error") return;
    this.status = "downloading";
    this.loaded = 0;
    this.total = undefined;
    const dataset = await this.#datasetDownload();
    // Record the published dataset version rather than the app version, so the marker
    // stays comparable with the version passed to refresh() later on.
    const version = dataset.version === "unknown" ? (this.dataVersion ?? "unknown") : dataset.version;
    try {
      await this.send({ type: "build", version, url: dataset.url, bytes: dataset.bytes, fallbackUrl: dataset.fallbackUrl }, "status");
      localStorage.setItem(MARKER_KEY, version);
      this.#subtreeStats.clear();
      this.#gradeUsage = undefined;
      await this.syncLocalEdits();
      this.lastError = undefined;
      this.status = "ready";
    } catch (err) {
      console.error("Failed to build the local database:", err);
      this.lastError = err instanceof Error ? err.message : String(err);
      this.status = "error";
    }
  }

  /** Rebuilds the local database only when the published dataset has changed. */
  async refresh(dataVersion: string, bytes?: number): Promise<void> {
    await this.init();
    if (this.status !== "ready") return;

    const dataset = await this.#datasetDownload();
    const version = dataset.version === "unknown" ? dataVersion : dataset.version;
    const current = await this.send({ type: "status", version }, "status");
    if (current.ready) {
      localStorage.setItem(MARKER_KEY, version);
      return;
    }

    this.status = "downloading";
    this.loaded = 0;
    this.total = undefined;
    try {
      await this.send(
        {
          type: "build",
          version,
          url: dataset.url,
          bytes: dataset.bytes ?? bytes,
          fallbackUrl: dataset.fallbackUrl,
          changes: dataset.changes,
        },
        "status",
      );
      localStorage.setItem(MARKER_KEY, version);
      this.#subtreeStats.clear();
      this.#gradeUsage = undefined;
      this.upstreamChanged = false;
    } catch (err) {
      console.error("Failed to refresh the local database:", err);
    }
    // A failed refresh may have rolled back halfway through: resync either way
    await this.syncLocalEdits();
    this.status = "ready";
  }

  async getNode(slug: string): Promise<DataJSON | undefined> {
    return (await this.send({ type: "getNode", slug }, "node")).data;
  }

  async getChildren(slug: string): Promise<Record<string, DataJSON>> {
    return (await this.send({ type: "getChildren", slug }, "children")).data;
  }

  async getSubtreeElements(
    slug: string,
    limit?: number,
  ): Promise<{ data: Record<string, DataJSON>; truncated: boolean }> {
    const res = await this.send({ type: "getSubtreeElements", slug, limit }, "subtreeElements");
    return { data: res.data, truncated: res.truncated };
  }

  /** Raw image tag values (wikimedia_commons/image[:n]) of every element of a subtree (issue #600) */
  async getSubtreeImageTags(slug: string): Promise<string[]> {
    return (await this.send({ type: "getSubtreeImageTags", slug }, "subtreeImageTags")).values;
  }

  async getDiagnosticsStatus(slug: string): Promise<DiagnosticStatus | undefined> {
    return (await this.send({ type: "getDiagnosticsStatus", slug }, "diagnosticsStatus")).status;
  }

  /** World scan of every tagging diagnostic, with heatmap points per diagnostic (issue #468) */
  async getAllDiagnostics(): Promise<GlobalDiagnosticsResult> {
    return (await this.send({ type: "getAllDiagnostics" }, "allDiagnostics")).data;
  }

  async getSubtreeStats(slug: string): Promise<{ stats: SectorStats; children: Record<string, SectorStats> }> {
    const cached = this.#subtreeStats.get(slug);
    if (cached) return cached;
    const data = (await this.send({ type: "getSubtreeStats", slug }, "subtreeStats")).data;
    this.#subtreeStats.set(slug, data);
    for (const [childSlug, stats] of Object.entries(data.children)) {
      this.#subtreeStats.set(childSlug, { stats, children: {} });
    }
    return data;
  }

  async getGradeUsage(): Promise<Record<string, number>> {
    if (!this.ready) return {};
    this.#gradeUsage ??= (await this.send({ type: "getGradeUsage" }, "gradeUsage")).data;
    return this.#gradeUsage;
  }

  cachedSubtreeStats(slug: string): { stats: SectorStats; children: Record<string, SectorStats> } | undefined {
    return this.#subtreeStats.get(slug);
  }

  #invalidateSubtreeStats(slug: string) {
    // The ancestors fold the subtree into their aggregates: every cached level recomputes instead
    // of serving the stale numbers (the worker invalidates them the same way)
    let current: string | undefined = slug;
    while (current !== undefined) {
      this.#subtreeStats.delete(current);
      current = getParentSlug(current);
    }
    // The persisted bars of the areas table cover the same subtree (issue #635)
    invalidateStatBars(slug);
  }

  /** Fetches the raw elements for the given slugs, used by the search results overview (issue #166) */
  async getElements(slugs: string[]): Promise<Record<string, DataJSON>> {
    if (slugs.length === 0) return {};
    await this.init();
    if (!this.ready) return {};
    return (await this.send({ type: "getElements", slugs }, "elements")).data;
  }

  async getOnlyFilterMatch(filters: SearchFilters): Promise<{ slug: string; feature: DataJSON } | undefined> {
    return (await this.send({ type: "getOnlyFilterMatch", filters }, "onlyFilterMatch")).data;
  }

  async getTopLevelPoints(): Promise<TopLevelPoint[]> {
    return (await this.send({ type: "getTopLevel" }, "topLevel")).data;
  }

  /**
   * The map features of the dataset, optionally scoped to a bounding box (issue #518): the map
   * loads one viewport at a time instead of the whole ~100k-feature collection. Without a bbox
   * the full memoized collection is returned (needed for world-view clustering).
   */
  async getMapElements(bbox?: ViewportBbox): Promise<MapElementFeatureCollection> {
    return (await this.send({ type: "getMapElements", bbox }, "mapElements")).data;
  }

  /** Route point features of the dataset, optionally scoped to a bbox (logbook heatmap, issue #518) */
  async getRouteDots(bbox?: ViewportBbox): Promise<MapElementFeatureCollection> {
    return (await this.send({ type: "getRouteDots", bbox }, "routeDots")).data;
  }

  /** Looks elements up by OSM references like `way-123456`. Returns an entry only for the refs found. */
  async getByOsmRefs(refs: string[]): Promise<Record<string, OsmRefEntry>> {
    if (refs.length === 0) return {};
    await this.init();
    if (!this.ready) return {};
    return (await this.send({ type: "getOsmRefs", refs }, "osmRefs")).data;
  }

  /** Named elements within `radiusMeters` of a coordinate, to find replacements for deleted OSM elements */
  async getNearbyElements(lat: number, lon: number, radiusMeters: number): Promise<NearbyCandidate[]> {
    await this.init();
    if (!this.ready) return [];
    return (await this.send({ type: "getNearbyElements", lat, lon, radiusMeters }, "nearbyElements")).data;
  }

  /** Route candidates matching each queried name inside its area, for the tick import (issue #154) */
  async matchTicks(queries: { name: string; area?: string | string[] }[]): Promise<TickRouteMatch[][]> {
    if (queries.length === 0) return [];
    // The import runs from the settings pages where the dataset may not be downloaded yet:
    // wait for it instead of silently returning no matches for every tick (issue #225)
    await this.init();
    if (!(await this.whenReady(300_000))) return [];
    return (await this.send({ type: "matchTicks", queries }, "tickMatches")).data;
  }

  /** Area candidates matching each queried name, to pick a parent when adding a route to OSM */
  async matchAreas(queries: string[]): Promise<{ slug: string; data: DataJSON }[][]> {
    if (queries.length === 0) return [];
    await this.init();
    if (!(await this.whenReady())) return [];
    return (await this.send({ type: "matchAreas", queries }, "areaMatches")).data;
  }

  /**
   * Walks a hierarchical location hint (shallowest segment first) against the dataset: each
   * segment resolves to a region or area below the previous match, or null when absent
   * (issue #154). Used by the "Add to OSM" dialog to locate the parent crag of a tick.
   */
  async matchAreaChain(segments: string[]): Promise<({ slug: string; data: DataJSON } | null)[]> {
    if (segments.length === 0) return [];
    await this.init();
    if (!(await this.whenReady())) return [];
    return (await this.send({ type: "matchAreaChain", segments }, "areaChain")).chain;
  }

  /** Inserts or updates an OSM element in the local working copy. */
  async upsertElement(slug: string, feature: OsmFeature): Promise<void> {
    await this.init();
    // Local creations can happen while the dataset is still downloading: wait instead of
    // silently dropping the element, or the ticks list could never place it
    if (!(await this.whenReady())) return;
    await this.send({ type: "upsertElement", slug, feature }, "elementUpserted");
    this.#invalidateSubtreeStats(slug);
    this.#gradeUsage = undefined;
  }

  /** Removes an OSM element from the local working copy (the worker invalidates its stats ancestors). */
  async deleteElement(slug: string): Promise<void> {
    await this.init();
    if (!(await this.whenReady())) return;
    await this.send({ type: "deleteElement", slug }, "elementDeleted");
    this.#invalidateSubtreeStats(slug);
    this.#gradeUsage = undefined;
  }

  /** Deletes the whole local database: the next load rebuilds it from the static API (issue #369) */
  async destroy(): Promise<void> {
    if (browser) localStorage.removeItem(MARKER_KEY);
    this.#subtreeStats.clear();
    this.#gradeUsage = undefined;
    this.status = "unknown";
    try {
      await this.send({ type: "destroy" }, "destroyed");
    } catch (err) {
      // The worker may already be gone (crashed or another tab destroyed the database):
      // the reload below rebuilds from scratch either way
      console.warn("Could not destroy the local database cleanly:", err);
    }
  }

  /** Waits shortly for the database to become ready (downloads can take a while) */
  async whenReady(timeoutMs = 20_000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!this.ready) {
      if (this.status === "error" || Date.now() > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return true;
  }

  /** Streams the matching slugs to `onBatch`. `next()` runs for `budgetMs`, and resolves true when there are no more results. */
  filter(filters: SearchFilters, onBatch: (slugs: string[]) => void, budgetMs = 10_000): FilterSearch {
    const searchId = this.nextId++;
    this.searches.set(searchId, onBatch);
    let started = false;
    return {
      next: async () => {
        const first = !started;
        started = true;
        const res = await this.send(
          first ? { type: "filterStart", searchId, filters, budgetMs } : { type: "filterMore", searchId, budgetMs },
          "matchPause",
        );
        if (res.exhausted) this.searches.delete(searchId);
        return res.exhausted;
      },
      cancel: () => {
        this.searches.delete(searchId);
        if (started) this.transport?.postMessage({ type: "filterCancel", searchId, id: this.nextId++ });
      },
    };
  }
}

export const localDb = new LocalDb();

if (browser) {
  // The database is shared across tabs (issue #208): when another tab downloads or refreshes
  // the dataset it updates the version marker, and this tab re-checks the shared database.
  // When the marker is removed, another tab cleared the downloaded data: destroy the shared
  // database here too, otherwise the tab holding the OPFS pool would keep it (issue #425)
  addEventListener("storage", (event) => {
    if (event.key !== MARKER_KEY) return;
    if (event.newValue === null) void localDb.destroy();
    else localDb.recheck();
  });
}
