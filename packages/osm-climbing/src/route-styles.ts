import { isViaFerrata } from "./osm-tags.js";

export const ROUTE_STYLE_COLORS: Record<string, string> = {
  sport: "#3b82f6",
  viaferrata: "#84cc16",
  boulder: "#a855f7",
  trad: "#f59e0b",
  aid: "#ef4444",
  ice: "#06b6d4",
  mixed: "#14b8a6",
  dry: "#0d9488",
  toprope: "#ec4899",
  deepwater: "#0284c7",
  other: "#64748b",
};

export const ROUTE_STYLE_LABELS: Record<string, string> = {
  sport: "Sport",
  viaferrata: "Via ferrata",
  boulder: "Boulder",
  trad: "Trad",
  aid: "Aid",
  ice: "Ice",
  mixed: "Mixed ice",
  dry: "Dry",
  toprope: "Top rope",
  deepwater: "Deep-water solo",
  other: "Other",
};

export const CLIMBING_STYLE_OPTIONS = [
  ["sport", "Sport"],
  ["trad", "Trad"],
  ["boulder", "Boulder"],
  ["toprope", "Top rope"],
  ["aid", "Aid"],
  ["ice", "Ice"],
  ["mixed", "Mixed ice"],
  ["dry", "Dry tooling"],
  ["deepwater", "Deep-water solo"],
  ["viaferrata", "Via ferrata"],
] as const;

export function extractRouteStyle(tags: Record<string, string>): string {
  if (isViaFerrata(tags)) {
    return "viaferrata";
  }
  if (
    tags["climbing:boulder"] === "yes" ||
    tags.climbing === "boulder" ||
    tags.climbing === "bouldering" ||
    tags["climbing:grade:fb"] ||
    tags["climbing:grade:font"] ||
    tags["climbing:grade:fontainebleau"] ||
    tags["climbing:grade:hueco"] ||
    tags["climbing:grade:vscale"]
  ) {
    return "boulder";
  }
  if (tags["climbing:aid"] === "yes" || tags["climbing:grade:aid"]) {
    return "aid";
  }
  if (tags["climbing:ice"] === "yes" || tags["climbing:grade:ice"]) {
    return "ice";
  }
  if (tags["climbing:mixed"] === "yes" || tags["climbing:grade:mixed"]) {
    return "mixed";
  }
  if (tags["climbing:dry"] === "yes" || tags["climbing:grade:dry"]) {
    return "dry";
  }
  if (tags["climbing:trad"] === "yes") {
    return "trad";
  }
  if (tags["climbing:sport"] === "yes") {
    return "sport";
  }
  if (tags["climbing:toprope"] === "yes") {
    return "toprope";
  }
  if (tags["climbing:deepwater"] === "yes") {
    return "deepwater";
  }
  return "sport";
}

export function isIceRoute(tags: Record<string, string> | undefined): boolean {
  if (!tags) return false;
  return (
    tags["climbing:ice"] === "yes" ||
    tags["climbing:dry"] === "yes" ||
    tags.climbing === "drytooling" ||
    !!tags["climbing:grade:ice"] ||
    !!tags["climbing:grade:dry"]
  );
}

export function isTradRoute(tags: Record<string, string> | undefined): boolean {
  if (!tags) return false;
  if (tags["climbing:trad"] === "yes") return true;
  const style = extractRouteStyle(tags);
  return style === "trad";
}

function cross2D(o: [number, number], a: [number, number], b: [number, number]): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

/** Convex hull via Monotone Chain, counterclockwise, without duplicates; collinear points collapse to the two ends */
function convexHull(points: [number, number][]): [number, number][] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]).filter((p, i, all) => i === 0 || p[0] !== all[i - 1]![0] || p[1] !== all[i - 1]![1]);
  const chain = (ordered: [number, number][]) => {
    const out: [number, number][] = [];
    for (const p of ordered) {
      while (out.length >= 2 && cross2D(out[out.length - 2]!, out[out.length - 1]!, p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  const hull = chain(pts).concat(chain(pts.reverse()));
  return hull.length > 0 ? hull : pts.slice(0, 1);
}

export const SECTOR_BUFFER_1M = 0.00001; // ~1 meter in degrees

/**
 * The outline of a sector (issue #726): one rounded shape enclosing every point, the convex
 * hull grown by a circle. The radius scales with the sector (a twentieth of its size, at least
 * `bufferDist`) so the rounding shows at any zoom, and the work happens in a local projection
 * (longitudes scaled by cos(latitude)) so the corners are round on the map, not stretched.
 */
export function buildSectorContour(points: [number, number][], bufferDist = 2 * SECTOR_BUFFER_1M): [number, number][] {
  if (points.length === 0) return [];
  const k = Math.cos(((points.reduce((s, p) => s + p[1], 0) / points.length) * Math.PI) / 180) || 1;
  const hull = convexHull(points.map(([x, y]) => [x * k, y]));
  const xs = hull.map((p) => p[0]);
  const ys = hull.map((p) => p[1]);
  const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const r = Math.max(bufferDist, size / 20);
  // Every hull vertex gets the arc between the outward normals of its two edges; a single point
  // gets a whole circle (its "edges" are degenerate)
  const normalAngle = (a: [number, number], b: [number, number]) => Math.atan2(-(b[0] - a[0]), b[1] - a[1]);
  const step = Math.PI / 16;
  const ring: [number, number][] = [];
  hull.forEach((p, i) => {
    const prev = hull[(i - 1 + hull.length) % hull.length]!;
    const next = hull[(i + 1) % hull.length]!;
    const from = hull.length === 1 ? 0 : normalAngle(prev, p);
    let to = hull.length === 1 ? 2 * Math.PI : normalAngle(p, next);
    while (to <= from) to += 2 * Math.PI;
    for (let a = from; ; a += step) {
      const angle = Math.min(a, to);
      ring.push([(p[0] + r * Math.cos(angle)) / k, p[1] + r * Math.sin(angle)]);
      if (angle === to) break;
    }
  });
  ring.push([...ring[0]!]);
  return ring;
}

export const FEATURE_COLORS = {
  cliff: { fill: "#78350f", stroke: "#fde68a", label: "Cliff" },
  area: { fill: "#ea580c", stroke: "#ffffff", label: "Area / Crag" },
  gym: { fill: "#059669", stroke: "#ffffff", label: "Gym" },
} as const;
