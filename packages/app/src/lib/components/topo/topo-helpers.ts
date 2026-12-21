import type { AppDataTree } from "#lib/data/app-data-tree.svelte.js";
import { featureToType } from "#lib/data/parse/data.js";
import { getGrade } from "@bloknote/osm-climbing";
import type { DataTree, Grade } from "#lib/types.js";
import type { Key, OsmFeature, Tags } from "osm-api";

export type CommonsImage = {
  key: string;
  pathKey: string;
  title: string;
  normalizedTitle: string;
  drawable: boolean;
};

export type RoutePoint = {
  x: number;
  y: number;
  marker: string;
  dottedAfter: boolean;
};

export type ResolvedImage = {
  src: string;
  page: string;
};

export type TreeRouteInfo = {
  slug: string;
  name: string;
  grade?: Grade;
  feature: OsmFeature;
};

export type RouteOverlayPath = {
  slug: string;
  label: string;
  points: RoutePoint[];
  active: boolean;
  /** Being edited: the path editor draws its points (issue #716) */
  editing?: boolean;
  /** Route color, reusing the map color scheme: grade color, else style color (issue #167) */
  color?: string;
};

export function normalizeCommonsTitle(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\/commons\.wikimedia\.org\/wiki\//i, "")
    .replaceAll("_", " ");
}

/**
 * Extracts the `File:...` Commons title from a pasted URL or title (issue #460): accepts the file
 * page URL (`commons.wikimedia.org/wiki/File:Crag.jpg`), `Special:FilePath` links, direct
 * `upload.wikimedia.org` URLs (including `/thumb/` ones), or a bare `File:` title. Returns
 * undefined for anything else.
 */
export function commonsTitleFromUrl(value: string): string | undefined {
  const input = value.trim();
  if (!input) return undefined;
  // A bare title, or the file page URL: normalizeCommonsTitle strips the wiki prefix of both
  const title = normalizeCommonsTitle(input);
  if (/^(file|image):/i.test(title)) return title;
  if (!/^https?:\/\//i.test(input)) return undefined;
  if (!URL.canParse(input)) return undefined;
  const url = new URL(input);
  const decoded = (segment: string) => {
    try {
      return decodeURIComponent(segment).replaceAll("_", " ");
    } catch {
      return undefined;
    }
  };
  if (url.hostname === "commons.wikimedia.org" || url.hostname === "commons.m.wikimedia.org") {
    const filePath = /\/Special:FilePath\/([^/?#]+)/i.exec(url.pathname)?.[1];
    if (filePath) {
      const file = decoded(filePath);
      return file ? `File:${file}` : undefined;
    }
    const page = decoded(url.pathname.split("/wiki/")[1] ?? "");
    return page && /^(file|image):/i.test(page) ? page : undefined;
  }
  if (url.hostname === "upload.wikimedia.org") {
    // .../wikipedia/commons/<h1>/<h2>/<file> and thumbnails
    // .../wikipedia/commons/thumb/<h1>/<h2>/<file>/<thumbname>: the Commons file name is the
    // segment before the thumbnail name
    const segments = url.pathname.split("/").filter(Boolean);
    const fileName = segments[2]?.toLowerCase() === "thumb" ? segments.at(-2) : segments.at(-1);
    const file = fileName ? decoded(fileName) : undefined;
    return file ? `File:${file}` : undefined;
  }
  return undefined;
}

export function commonsImageKey(value: string): string {
  return normalizeCommonsTitle(value).toLowerCase();
}

/** Google photo links cannot be displayed in the topo viewer: they are not direct image files
 * and are frequently unreachable. They are flagged as invalid instead of silently failing
 * (issue #639). */
export function isGoogleImageUrl(title: string): boolean {
  if (!/^https?:\/\//i.test(title)) return false;
  try {
    const host = new URL(title).hostname.toLowerCase();
    return (
      host === "google.com" ||
      host === "goo.gl" ||
      host.endsWith(".google.com") ||
      host.endsWith(".googleusercontent.com") ||
      host.endsWith(".gstatic.com")
    );
  } catch {
    return false;
  }
}

export function getImagesFromTags(tags: Tags | undefined): CommonsImage[] {
  if (!tags) return [];
  return Object.entries(tags)
    .filter(([key, value]) => /^(wikimedia_commons|image)(?::\d+)?$/.test(key) && value)
    .map(([key, title]) => ({
      key,
      pathKey: `${key}:path`,
      title: title!,
      normalizedTitle: normalizeCommonsTitle(title!),
      drawable: key.startsWith("wikimedia_commons"),
    }))
    .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
}

export function findMatchingImageTag(tags: Tags | undefined, title: string): CommonsImage | undefined {
  const target = commonsImageKey(title);
  return getImagesFromTags(tags).find((img) => commonsImageKey(img.title) === target);
}

export function findNextImageTagKey(tags: Tags | undefined): Key {
  const t = tags ?? {};
  if (!t.wikimedia_commons) return "wikimedia_commons";
  let suffix = 1;
  while (t[`wikimedia_commons:${suffix}`]) suffix++;
  return `wikimedia_commons:${suffix}` as Key;
}

export function parsePath(value: string | undefined): RoutePoint[] {
  if (!value) return [];
  const points: RoutePoint[] = [];
  for (const segment of value.split("|")) {
    const match = /^(\d*\.?\d+),(\d*\.?\d+)([BAPSU]?)(:?)$/.exec(segment);
    if (!match) return [];
    const x = Number(match[1]);
    const y = Number(match[2]);
    if (x < 0 || x > 1 || y < 0 || y > 1) return [];
    points.push({ x, y, marker: match[3]!, dottedAfter: match[4] === ":" });
  }
  return points;
}

export function formatPath(points: RoutePoint[]): string {
  return points
    .map(({ x, y, marker, dottedAfter }) => `${x.toFixed(3)},${y.toFixed(3)}${marker}${dottedAfter ? ":" : ""}`)
    .join("|");
}

function collectRoutesUnder(node: DataTree | undefined, out: TreeRouteInfo[], visited = new Set<DataTree>()) {
  if (!node || visited.has(node)) return;
  visited.add(node);
  for (const [childSlug, child] of Object.entries(node.children ?? {})) {
    if (child.feature.type === "geographic") continue;
    const type = featureToType(child.feature);
    if (type === "route") {
      const f = child.feature as OsmFeature;
      out.push({
        slug: childSlug,
        name: f.tags?.name || "Unnamed route",
        grade: f.tags ? getGrade(f.tags)?.v : undefined,
        feature: f,
      });
    } else if (type === "area") {
      collectRoutesUnder(child, out, visited);
    }
  }
}

/** Collects routes from the tree related to `featureSlug` (descendant routes for an area, or self + siblings for a route). */
export function getRelatedTreeRoutes(tree: AppDataTree, featureSlug: string): TreeRouteInfo[] {
  const current = tree.getReactiveNode(featureSlug);
  if (!current || current.feature.type === "geographic") return [];

  const currentType = featureToType(current.feature);
  const routes: TreeRouteInfo[] = [];

  if (currentType === "route") {
    const f = current.feature as OsmFeature;
    routes.push({
      slug: featureSlug,
      name: f.tags?.name || "Unnamed route",
      grade: f.tags ? getGrade(f.tags)?.v : undefined,
      feature: f,
    });
    const parent = tree.getParentReactiveNode(featureSlug);
    if (parent) {
      const siblings: TreeRouteInfo[] = [];
      collectRoutesUnder(parent, siblings);
      for (const s of siblings) {
        if (s.slug !== featureSlug) routes.push(s);
      }
    }
  } else {
    collectRoutesUnder(current, routes);
  }

  return routes;
}

/** Collects distinct images from parent / siblings / children that can be reused on the current feature. */
export function getReusableTreeImages(
  tree: AppDataTree,
  featureSlug: string,
  ownImages: CommonsImage[],
): CommonsImage[] {
  const ownKeys = new Set(ownImages.map((img) => commonsImageKey(img.title)));
  const seen = new Set<string>();
  const result: CommonsImage[] = [];

  const addFromFeature = (f: OsmFeature | undefined) => {
    if (!f?.tags) return;
    for (const img of getImagesFromTags(f.tags)) {
      const k = commonsImageKey(img.title);
      if (ownKeys.has(k) || seen.has(k)) continue;
      seen.add(k);
      result.push(img);
    }
  };

  const parent = tree.getParentReactiveNode(featureSlug);
  if (parent && parent.feature.type !== "geographic") {
    addFromFeature(parent.feature);
    for (const child of Object.values(parent.children ?? {})) {
      if (child.feature.type !== "geographic") addFromFeature(child.feature);
    }
  }
  const current = tree.getReactiveNode(featureSlug);
  for (const child of Object.values(current?.children ?? {})) {
    if (child.feature.type !== "geographic") addFromFeature(child.feature);
  }

  return result;
}

/** Resolves direct image URL + page URL for a Wikimedia Commons title; a category shows its first
 * loaded file (issue #722) */
export function directCommonsImage(
  image: CommonsImage,
  categoryFiles: Record<string, string[] | undefined>,
): ResolvedImage | undefined {
  if (isCommonsCategory(image)) {
    const [file] = expandCommonsCategories([image], categoryFiles);
    return file && file !== image ? directCommonsImage(file, {}) : undefined;
  }
  if (!image.drawable && /^https?:\/\//i.test(image.title)) return { src: image.title, page: image.title };
  const file = image.normalizedTitle.replace(/^(file|image):/i, "");
  const page = `https://commons.wikimedia.org/wiki/${encodeURIComponent(image.normalizedTitle.replaceAll(" ", "_"))}`;
  return {
    src: `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file)}?width=1600`,
    page,
  };
}

const TOPO_PATH_COLORS = [
  "#ef4444",
  "#2563eb",
  "#16a34a",
  "#f97316",
  "#9333ea",
  "#0891b2",
  "#db2777",
  "#65a30d",
  "#7c3aed",
  "#eab308",
];

/** Stable, visually distinct color per route, independent of its grade or climbing style. */
export function topoPathColor(slug: string): string {
  let hash = 0;
  for (const char of slug) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return TOPO_PATH_COLORS[(hash >>> 0) % TOPO_PATH_COLORS.length]!;
}

/** The files of a Wikimedia Commons category (issue #722): the first 50, without the subcategories */
export async function fetchCommonsCategoryFiles(title: string): Promise<string[]> {
  const params = new URLSearchParams({
    action: "query",
    list: "categorymembers",
    cmtitle: normalizeCommonsTitle(title),
    cmtype: "file",
    cmlimit: "50",
    format: "json",
    origin: "*",
  });
  const response = await fetch(`https://commons.wikimedia.org/w/api.php?${params}`);
  if (!response.ok) throw new Error(`Commons category ${title}: HTTP ${response.status}`);
  const data = (await response.json()) as { query?: { categorymembers?: { title: string }[] } };
  return (data.query?.categorymembers ?? []).map((member) => member.title);
}

export const isCommonsCategory = (image: CommonsImage) => /^category:/i.test(image.normalizedTitle);

/** Replaces each loaded category by its files (issue #722): they are images of their own, paths can
 * be drawn on them like on tagged files. Their key is not a tag key: they are not removable one by
 * one. A category that is not loaded stays, to show its loading or unavailable state. */
export function expandCommonsCategories(
  images: CommonsImage[],
  categoryFiles: Record<string, string[] | undefined>,
): CommonsImage[] {
  return images.flatMap((image) => {
    const titles = isCommonsCategory(image) ? categoryFiles[image.normalizedTitle] : undefined;
    if (!titles?.length) return [image];
    return titles.map((title, index) => ({
      key: `${image.key}#${index}`,
      pathKey: "",
      title,
      normalizedTitle: normalizeCommonsTitle(title),
      drawable: true,
    }));
  });
}
