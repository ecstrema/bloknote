# `packages/common` Agent Guidelines

`packages/common` holds shared TypeScript interfaces, constants, and utility functions used across all packages in the Bloknote monorepo.

---

## 1. Key Responsibilities & Helpers

### OpenStreetMap Static Identifiers

- Uniform identifier format: `<type>:<id>` (e.g. `node:12345`, `way:67890`, `relation:101112`).
- Functions in `src/helpers.ts`:
  - `getStaticIdentifier(type, id)`: builds a typed `OsmIdentifier`.
  - `parseOsmPathSegment(segment)`: extracts type and numeric ID from URL slugs formatted like `node-12345`.
  - `haversineMeters(a, b)`: great-circle distance in meters (the single shared implementation across the monorepo, benchmarked against the alternatives it replaced).

### OSM Index Bucket Sharding

- To allow the static frontend to look up individual OSM features by ID without downloading one giant index file, index data is partitioned across 1,024 shards.
- Constant: `OSM_INDEX_BUCKETS = 1024`.
- Function: `osmIndexFile(type, id)` returns `osm-index/${type}-${id % OSM_INDEX_BUCKETS}.json`.

### Overpass Types & Query Helpers

- `src/overpass.ts` defines the Overpass endpoint priority used by `tryOverpassInstances(request, { overpassCh })`: `overpass.ch` with an API key when available (issue #285), then the official instance, then `overpass.private.coffee` as a last-resort fallback.
- The API key is read by `overpassChApiKey()`: `VITE_OVERPASS_CH_API_KEY` in the app (baked into the bundle by Vite from `packages/app/.env.local`) or `OVERPASS_CH_API_KEY` in Bun/Node (climbing-data-gen loads that same `.env.local` through `src/config.ts`). Without a key, only the official instance and private.coffee are used.
- Queries that run longer than the overpass.ch free plan allows (60 s) pass `overpassCh: false` to skip it — currently only the worldwide cliffs bootstrap used when the hierarchy index is missing. The per-zone cliffs queries are small enough for the 60 s cap (issue #416), and fall back to the official instance automatically.
- Failures are reported by instance name only, so the API key never leaks into error messages.

### Atmosphere (also called AT Protocol, or atproto) Models & Helpers

- `src/atproto/types.ts`: TypeScript interfaces mirroring the Atmosphere lexicons (`org.bloknote.*`) for ticks (`TickRecord`), comments (`CommentRecord`), ratings (`RatingRecord`), bookmarks (`StarRecord`), and user profiles (`ProfileRecord`), along with ATProto Spaces wrappers.
- `src/atproto/stats.ts`: `computeUserStats(ticks)` dynamically aggregates user statistics (sends, attempts, style breakdown, grade pyramid) client-side from ticks without requiring a separate stats record.

---

## 2. Invariants

- Keep this package minimal, pure, and dependency-free.
- Any helper added here must be applicable to at least two monorepo packages.
- All exports must be re-exported through `src/index.ts`.
