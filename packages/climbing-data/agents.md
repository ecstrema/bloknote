# `packages/climbing-data`

This directory holds the **data artifacts** of the worldwide climbing static API. The generation
pipeline itself is the Rust binary **`crates/data-gen`** (issue #418); this directory is the
location of its raw caches and of its output, plus the documentation of the pipeline.

---

## 1. Layout

```text
Overpass API (sport=climbing) + OSM replication diffs (issue #416)
          |
          v
  src/climbing.json, src/cliffs.json (cached raw OSM responses, kept current with the diffs)
          |
          +<-- @bloknote/reverse-geocoding-data (output/hierarchy-index.json)
          |
          v
  Rust pipeline (crates/data-gen): point-in-polygon geolocation + static API generation
          |
          v
  build/
    |-- world/.../<region>/  (down to SUBTREE_DEPTH = 4 slug segments, e.g. europe/spain/andalucia/malaga)
    |     |-- data.json      (clustered climbing feature for this region)
    |     |-- children.json  (direct children, used for tree navigation)
    |     |-- subtree.json   (only at depth 4: every deeper node by its slug relative to this one,
    |     |                   replacing their own data.json/children.json; the app derives the
    |     |                   children from it: ~24k files instead of ~200k)
    |     |-- feed.xml       (RSS feed of recent subtree edits, one post per OpenStreetMap changeset, only written when recent items exist)
    |-- world/download.json  (flat record of every feature, keyed by slug)
    |-- world/data-version.json (date-based version number (YYYYMMDD) and generation timestamp, used for client change detection and data age display)
    |-- world/diagnostics.json (generation diagnostics (issue #420): places outside every region, duplicate paths and roots without coordinates; read by the /diagnostics page of the app, which re-queries every impacted place from OSM on open)
    |-- world/cliffs.pmtiles (every natural=cliff of the world, tiled into one PMTiles vector archive at zoom 14: the map fetches only the tiles of its viewport through HTTP range requests, cached block by block by the service worker, and the tile properties carry the node ids and the whole way geometry so cliff ways stay editable from the tiles alone; written by the hand-rolled encoder in vectile.rs, issues #55, #616)
    `-- osm-index/node-*.json   (sharded OSM node index for live OSM lookups; route parts are not indexed: an OSM id never resolves to a part)
```

Raw caches are written with one element per line (`download::write_overpass_atomic`), so the
cliffs scan streams `src/cliffs.json` instead of parsing it whole.

## 2. The Rust pipeline (`crates/data-gen`)

Run with `bun run build:climbing-data` from the repository root (or
`cargo run --release --manifest-path crates/data-gen/Cargo.toml`). The update model (issues #416
and #418):

- **Bootstrap**: a full Overpass download happens only when a raw cache is missing, or explicitly
  via `--redownload` (or `--redownload-climbing` / `--redownload-cliffs`). The cliffs bootstrap is
  one worldwide query (~4 min) on the official instance, beyond the overpass.ch free plan. Use it when the cache
  drifted away (a bug in the incremental path): the diffs must be able to recompute the latest
  state, so a stale cache is a hard error instead of a silent re-download.
- **Diff updates** (default): the hourly (fresh caches) or daily (older caches) `.osc` change
  files from planet.osm.org are filtered by the cache's query selector, applied to the raw cache,
  and the changed elements are re-fetched from Overpass with their coordinates in one explicit-id
  query per 2500 elements. Nothing is written unless every diff was applied (atomic `.tmp` +
  rename). A cache older than 31 days cannot be updated incrementally: run `--redownload`.
- **Generation**: `--no-update` skips the network entirely (except the RSS previous-version
  fetches) and regenerates the API from the caches as they are.

Key modules (crates/data-gen/src):
- **`download.rs`**: Overpass access with instance fallback (overpass.ch with the
  `OVERPASS_CH_API_KEY` from `packages/app/.env.local`, official instance, private.coffee) and 10
  retries with 60 s delays.
- **`osc.rs` + `replication.rs`**: `.osc.gz` streaming parser (the daily planet diffs decompress
  to more than 2 GB) and the diff-window resolver / cache updater.
- **`geo.rs`**: hierarchy-index walk with bbox prefilter, LRU boundary cache and a
  point-in-polygon matching @turf/boolean-point-in-polygon 7 semantics (boundary counts inside).
- **`static_api.rs`**: regional directory buckets, `data.json`/`children.json`/`feed.xml`/
  `download.json`/`data-version.json` and the sharded `osm-index`.
- **`rss.rs`**: one post per OpenStreetMap changeset, grouped from the Overpass metadata, with
  change summaries diffed against the previous version (persisted in
  `src/rss-previous-versions.json`, issue #228).
- **`cliffs.rs`**: the worldwide cliffs cache (`src/cliffs.json`, bootstrap + diffs) and its
  streaming scan, which collects every cliff for `vectile.rs` and the decimated way geometries
  injected into the tree cliff ways (issue #441). A failed cliffs update or scan only logs a
  warning: the climbing API is generated without them.
- **CI caching**: `src/climbing.json` and `src/cliffs.json` are gitignored and cached in `.github/workflows/deploy.yml` with a weekly key. A missing cache is
  bootstrapped automatically; bump the cache key suffix to force a refresh.

---

## 3. TypeScript surface moved to where it is used

The static API types (`DataJSON`, `GeographicFolderElement`, `Coordinates`, `CliffPoint`, ...)
live in **`@bloknote/common`** (`packages/common/src/types.ts`). The boundary-editor helpers
(`world-points.ts`, `world.ts`, `replication.ts`, `osc.ts`) live in
**`packages/app/src/routes/edit-map/`** (paths config in `packages/app/src/lib/server/config.ts`).
The Overpass query selector of `packages/app/src/routes/edit-map/world-points.ts` must stay in
sync with `crates/data-gen/src/world_points.rs`.

---

## 4. Agent Warnings

- **Large Datasets**: `src/climbing.json` is tens of MB, `src/cliffs.json` hundreds of MB, and
  the `build/` output directory contains hundreds of thousands of files across gigabytes. Never
  run unfiltered file searches or recursive grep over this directory.
- **Deterministic Placement**: A climbing place is assigned to the first sibling by alphabetical
  slug whose boundary polygon contains it. Points outside of all boundaries are dropped.
- **Client Sync Is a Full Redownload**: The app compares `world/data-version.json` against the
  version marker stored in the browser. Keep `download.json` compact because every user pays for
  it (~42 MB raw / ~6 MB gzipped) on every dataset change.
- **Overpass Header Latency**: Overpass sends response headers only when the whole query is done;
  a refresh can legitimately run for many minutes and the downloader retries up to 10 times with
  60 s delays.
- **Rust Toolchain**: `cargo` must be on PATH (see `.github/workflows/deploy.yml` for the CI
  setup); the release profile matters for the geolocation-heavy runs.
