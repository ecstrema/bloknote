# `packages/app` Agent Guidelines

`packages/app` contains the Bloknote SvelteKit application. It compiles to a static single-page web app deployed to GitHub Pages, capable of full offline browsing and in-browser OpenStreetMap editing.

---

## 1. Tech Stack & Dependencies

- **Framework**: SvelteKit with `@sveltejs/adapter-static` and Svelte 5.
- **Styling**: Tailwind CSS v4 (`@tailwindcss/vite`) with `tailwind-variants` and `clsx`/`tailwind-merge` (`cn` helper).
- **Component Primitives**: `shadcn-svelte` (configured in `components.json`), Bits UI (`bits-ui`), Lucide icons (`@lucide/svelte`), UI atoms in `src/lib/components/ui/`.
- **Mapping & Charts**: MapLibre GL (`maplibre-gl`), LayerChart (`layerchart`), D3 scale (`d3-scale`).
- **Data & Storage**: SQLite in WebAssembly (`@sqlite.org/sqlite-wasm`) via OPFS/IndexedDB, `osm-api` for Overpass and OSM changeset submissions.
- **Localization**: Wuchale (`@wuchale/svelte`, `wuchale`), PO gettext files in `src/locales/`.

---

## 2. Directory Structure

```text
src/
|-- lib/
|   |-- components/
|   |   |-- ui/          # Atomic primitives: Button, Input, Select, Textarea, Dialog, Table, etc.
|   |   |-- editable/    # In-place editable tags: editable-tag.svelte and typed wrappers
|   |   |-- shell/       # Top navigation, responsive breadcrumbs, OSM changes modal, sidebar
|   |   |-- grade/       # HolyGrade badge component
|   |   `-- location-map.svelte # Shared MapLibre WebGL map instance
|   |-- data/
|   |   |-- app-state.ts # Unified app store (DataTree, breadcrumbs, OSM user, undo stack)
|   |   |-- db/          # local-db.svelte.js (SQLite WASM client storage & sync)
|   |   |-- network/     # OSM OAuth, Commons upload, API endpoints
|   |   |-- parse/       # OSM tags, routes, climbing styles, localized names
|   |   `-- settings.svelte.ts # Reactive localStorage user preferences
|   `-- i18n.svelte.ts   # Locale state and translation helpers
|-- locales/             # en.po, fr.po, de.po, es.po, it.po, pt.po
|-- routes/
    |-- +layout.svelte   # Root shell (progress bar, updates, theme/locale init)
    |-- +page.svelte     # Continent landing page
    |-- world/[...slug]/ # Dynamic climbing tree hierarchy (geographic, area, gym, route)
    |-- blog/            # Blog (online-only, never cached by the service worker): mdsvex posts
    |                    #   in content/, listed by +page and rendered by [post]
    |-- docs/            # Documentation pages (plain markdown in content/, rendered by [section])
    |-- edit-map/        # Interactive boundary polygon editor
    |-- grade-comparison/ # Route/boulder/ice/aid/danger scale comparison charts
    `-- settings/        # Preferences (theme, language, grading scales, low-data, OSM)
```

---

## 3. Component & Styling Architecture Rules

### The Golden Rule: Encapsulate Tailwind Classes in Atomic Components

- **NEVER** write repeated strings of visual utility classes (e.g. `border-input bg-background shadow-xs focus-visible:ring-2 ...`) across multiple pages or layout files.
- **Use the `shadcn-svelte` CLI**: Components included in `shadcn-svelte` should be installed via the `shadcn-svelte` CLI from `packages/app` (e.g., `bunx shadcn-svelte@latest add <component>`) rather than written or copied manually, so they match `components.json` and stay consistent with `src/lib/components/ui/`.
- **Standard Graphs & Charts**: Always use `layerchart` (`layerchart/svg`) with `d3-scale` for all charts and graphs (as in `src/routes/grade-comparison/GradeComparisonChart.svelte` and `src/lib/components/opening-hours.svelte`). Do not write custom hand-rolled `<svg>` charts.
- Place all styling, variants, and interactive states in atomic components under `src/lib/components/ui/`:
  - `<Button>` (`src/lib/components/ui/button/`)
  - `<Input>` (`src/lib/components/ui/input/`)
  - `<Select>` (`src/lib/components/ui/select/`)
  - `<Textarea>` (`src/lib/components/ui/textarea/`)
  - `<Dialog.*>` (`src/lib/components/ui/dialog/`)
  - `<Table.*>` (`src/lib/components/ui/table/`)
- Compound components (e.g., page views, modals, forms) should **only** add layout and positioning styles:
  ```svelte
  <!-- GOOD: Compound component only defines layout -->
  <div class="grid gap-4 sm:grid-cols-2">
    <Input bind:value={name} placeholder="Name" />
    <Select bind:value={scale}>
      <option value="french">French</option>
    </Select>
  </div>

  <!-- BAD: Bloated classes pasted into compound layout -->
  <input
    class="h-10 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
    ...
  />
  ```

### Modular Function & Component Reuse

- Keep files short (target < 100 LOC where feasible).
- Split large files by concern:
  - Route views (`routes/world/[...slug]/`) delegate to specialized child views: `geographic-page.svelte`, `area-page.svelte`, `gym-page.svelte`, `route-page.svelte`.
  - Editable metadata delegates to `editable-tag.svelte`: specialized wrappers like `editable-name.svelte` or `editable-grade.svelte` stay under 20 lines.

---

## 4. State Management & Data Patterns

### Svelte 5 Runes Patterns

- Use `$state()` for primitive values and reactive objects.
- Use `$state.raw()` for non-reactive external objects (e.g. `MapLibre` map instances, raw cached structures).
- Use `$derived()` for synchronous transformations and `$derived.by(() => ...)` for complex computations.
- Use `$props()` with explicit typing:
  ```svelte
  let { item = $bindable(), slug }: { item: DataTree; slug: string } = $props();
  ```
- Wrap reads that should not trigger effect subscriptions in `untrack(() => ...)`:
  ```ts
  $effect(() => {
    const id = page.url.searchParams.get("id");
    const found = untrack(() => appState.findOsmItemById(id));
    if (found) queriedItem = found;
  });
  ```

### AppState (`src/lib/data/app-state.ts`)

- Manages current node navigation, reactive data tree, breadcrumb hierarchy, and undo/redo operations.
- Coordinates with `osmUser` to track dirty changesets, local modifications, and submissions to the OSM API.

### LocalDb (`src/lib/data/db/local-db.svelte.js`)

- Runs SQLite WASM in the browser.
- Background worker downloads `data-version.json` and updates local tables for offline browsing and instant search.
- Data updates are never silent: a prompt banner in `+layout.svelte` asks to redownload when the published version differs from the local one (checked at startup and every 6 hours) or when a visited page shows newer OSM data. The banner shows the age of the local dataset, which comes from the date-based data version (YYYYMMDD).
- Honors `settings.lowData`: if low-data mode is on, it never downloads the worldwide dataset automatically.

---

## 5. Development & Testing Commands

```bash
# Typecheck
bun run check

# Watch typecheck
bun run check:watch

# Run unit tests
bun run test --run

# Dev server
bun run dev

# Regenerate region name translations
bun run region-names
```

### Production build duration (`bun run build`)

A full production build takes **~7–8 minutes** wall clock on this machine. The Vite bundle itself is
fast (~6 s), but **prerendering the whole world tree dominates (~5.5–6 min)** and the static adapter
adds ~1.5 more minutes. The generated world JSON is read+parsed once per build (LRU cache in
`src/lib/data/network/server-files.ts`) and the world dataset plus prerendered pages are hardlinked
into `build/` (see `vite.config.ts`), so disk usage stays low. When you run it, launch it in the
background (`nohup ... &` with output redirected to a log file) and poll the log with **exponential
backoff sleeps**: 30 s, 1 min, 2 min, 4 min — expect the "Prerendering" phase to sit silently for
several minutes before the adapter finishes. Do not use short fixed sleeps (30 s tool timeouts will
kill your polling loop), and do not assume the build is stuck during prerendering.

### Packed world pages (issue #701)

The deep world pages (crags and below, ~75k HTML files, ~5 GB) are not written as individual files:
the adapter packs them into `build/world-pages/<continent>.pack` (concatenated per-page gzip
members) plus a `<continent>.json` index (page path -> byte range), while the shallow tree
(continents, countries, regions, subregions) stays prerendered for search engines. The service
worker answers navigations to packed pages with a single HTTP range request into the archive (same
mechanism as the cliff tile archives, issue #616) and caches the decompressed pages in a
version-scoped cache. The packing logic lives in `pack-world-pages.ts` and
`src/lib/data/packed-world-pages.ts`.
