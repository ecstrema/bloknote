# Offline data & static builds

A scheduled pipeline compiles worldwide Overpass climbing data and regional GeoJSON boundaries into static
JSON endpoints, published as a versioned snapshot.

## Offline SQLite cache

In your browser, Bloknote downloads this snapshot into a local WebAssembly SQLite database so tree browsing,
filtering, and diagnostics work instantaneously—even offline.

## Service worker caches

- **App shell** — the application bundles and pages, refreshed network-first on each update.
- **Map tiles** — vector tiles, fonts and sprites from the map providers you enable, pruned with a FIFO cap.
- **Static API** — the per-page JSON of visited pages, refreshed network-first, and the parts of the
  worldwide cliff tile archive the map has shown, both pruned with FIFO caps so the storage stays
  bounded.
- **Topo images** — Wikimedia Commons images, pruned with a FIFO cap.
- **Edit-map** — the boundary editor is online-only: it needs live Overpass/OSM access and its boundary
  files are never stored offline.
