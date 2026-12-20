/**
 * The deep world pages (crags, walls and routes, at least 4 path segments below `world/`) are not
 * written as individual HTML files: they are packed into one archive per continent
 * (`world-pages/<continent>.pack`, concatenated per-page gzip members) with a small JSON index
 * (`world-pages/<continent>.json`, page path -> [offset, compressed length]). The service worker
 * answers navigations to those pages with a single HTTP range request into the archive (issue
 * #701), the same mechanism as the cliff tile archives (issue #616). The shallow tree (continents,
 * countries, regions, subregions) stays as plain files for search engines.
 */

/** Path segments below `world/` of the packed pages (4 = the crag level) */
const PACKED_SEGMENTS = 4;

/** A prerendered file path like `world/europe/france/<region>/<subregion>/<crag>/<page>.html` */
export function isPackedWorldPageFile(file: string): boolean {
  return file.startsWith("world/") && file.endsWith(".html") && file.split("/").length - 2 >= PACKED_SEGMENTS;
}

/** A URL pathname below the world pages, with the base already stripped (e.g. `/world/europe/...`) */
export function isPackedWorldPagePath(pathname: string, worldPath: string): boolean {
  const prefix = `${worldPath}/`;
  if (!pathname.startsWith(prefix)) return false;
  let relative = pathname.slice(prefix.length);
  if (relative.endsWith("/")) relative = relative.slice(0, -1);
  return relative !== "" && !relative.endsWith("/feed.xml") && relative.split("/").length > PACKED_SEGMENTS;
}

/** The index key of a packed page: the file path below `world-pages/`, like `europe/france/.../a.html` */
export function packedWorldPageKeys(pathname: string, worldPath: string): [string, string] {
  let relative = pathname.slice(worldPath.length + 1);
  if (relative.endsWith("/")) relative = relative.slice(0, -1);
  return [`${relative}.html`, `${relative}/index.html`];
}