import { attemptStyleOf, type TickRecord } from "@bloknote/common";
import type { Grade } from "#lib/types.js";

type LogbookFilterKind =
  | "grade"
  | "bin"
  | "period"
  | "weekday"
  | "ascent"
  | "outcome"
  | "style"
  | "day"
  | "days"
  | "range"
  | "area"
  | "rated"
  | "unrated"
  | "length"
  | "unmatched"
  | "text"
  | "search";

/** Order of the ticks list; "length" is opened by clicking the climbed-distance stat (issue #398) */
export type LogbookSortMode = "places" | "recent" | "name" | "grade" | "length";
export interface LogbookFilter {
  kind: LogbookFilterKind;
  /** "1" or "0" for the boolean kinds ("rated" is always "1"; "unrated" and "unmatched" too);
   * comma-separated ISO days for "days" (issue #747) */
  value: string;
  style?: string;
  /** Pretty label of the selection (e.g. the grade bin "5 · 5c+/6a"), shown in the filter chip (issue #413) */
  label?: string;
}

export interface TickChartMeta {
  grade?: Grade;
  gradeRef?: number;
  style?: string;
  coordinates?: { lat: number; lon: number };
  /** Whether the tick's route carries a star rating; subject-less ticks cannot (issue #514) */
  rated?: boolean;
  /** Route length in meters, when known (issue #673) */
  length?: number;
  /** Resolved route name (or the manual name of a subject-less tick), for the text search (issue #752) */
  name?: string;
}

const kinds = new Set<LogbookFilterKind>([
  "grade",
  "bin",
  "period",
  "weekday",
  "ascent",
  "outcome",
  "style",
  "day",
  "days",
  "range",
  "area",
  "rated",
  "unrated",
  "length",
  "unmatched",
  "text",
  "search",
]);

function gradeKey(grade: Grade): string {
  return `${grade.scale}:${grade.v}`;
}

export function tickStyle(tick: TickRecord): string {
  return tick.outcome === "attempt"
    ? attemptStyleOf(tick.attemptStyle)
    : (tick.sendStyle ?? "redpoint");
}

export function serializeLogbookFilter(filter: LogbookFilter | undefined): string {
  return filter ? [filter.kind, filter.value, filter.style ?? "", filter.label ?? ""].join("|") : "";
}

export function parseLogbookFilter(value: string | null): LogbookFilter | undefined {
  if (!value || value.length > 200) return;
  const [kind, selected, style, label] = value.split("|");
  if (!kinds.has(kind as LogbookFilterKind) || !selected) return;
  return {
    kind: kind as LogbookFilterKind,
    value: selected,
    ...(style ? { style } : {}),
    ...(label ? { label } : {}),
  };
}

/**
 * URL params holding the active logbook filter (issue #407): instead of the bespoke `tickFilter`
 * blob, the filter is written as self-describing params that reuse the shared query param scheme
 * of the sidebar search (issue #166) where the semantics match — `styles` for the climber type —
 * plus `q` for the quick text search (issue #752), `day`, `since`/`until` (date range), `period`,
 * `weekday`, `ascent`, `grade`, `bin` (with the optional `style` restriction and pretty `label`)
 * and `bbox` for the map-area selection. When several of these are present at once (the advanced
 * search dialog, issue #757) they are read back as one composite "search" filter matching every
 * sub-criterion.
 */
const FILTER_PARAM_KEYS = [
  "q",
  "day",
  "since",
  "until",
  "bbox",
  "styles",
  "grade",
  "style",
  "bin",
  "period",
  "weekday",
  "ascent",
  "outcome",
  "unrated",
  "rated",
  "length",
  "unmatched",
  "label",
];

export function writeLogbookFilterToParams(filter: LogbookFilter | undefined, url: URL): void {
  for (const key of FILTER_PARAM_KEYS) url.searchParams.delete(key);
  if (!filter) return;
  const setStyle = () => {
    if (filter.style) url.searchParams.set("style", filter.style);
  };
  switch (filter.kind) {
    case "text":
      url.searchParams.set("q", filter.value);
      break;
    case "search": {
      // A composite filter carries the params it was built from: write them all back
      const params = new URLSearchParams(filter.value);
      for (const key of FILTER_PARAM_KEYS) {
        const value = params.get(key);
        if (value) url.searchParams.set(key, value);
      }
      break;
    }
    case "days":
      // One or more selected days, comma-separated (issue #747)
      url.searchParams.set("day", filter.value);
      break;
    case "day":
      url.searchParams.set("day", filter.value);
      break;
    case "range": {
      const [start = "", end = ""] = filter.value.split("/");
      if (start) url.searchParams.set("since", start);
      if (end) url.searchParams.set("until", end);
      break;
    }
    case "area":
      url.searchParams.set("bbox", filter.value);
      break;
    case "style":
      url.searchParams.set("styles", filter.value);
      break;
    case "grade":
      url.searchParams.set("grade", filter.value);
      setStyle();
      break;
    case "bin":
      url.searchParams.set("bin", filter.value);
      setStyle();
      if (filter.label) url.searchParams.set("label", filter.label);
      break;
    case "period":
      url.searchParams.set("period", filter.value);
      setStyle();
      break;
    case "weekday":
      url.searchParams.set("weekday", filter.value);
      break;
    case "ascent":
      url.searchParams.set("ascent", filter.value);
      break;
    case "outcome":
      url.searchParams.set("outcome", filter.value);
      break;
    case "unrated":
      url.searchParams.set("unrated", "1");
      break;
    case "rated":
      url.searchParams.set("rated", "1");
      break;
    case "length":
      url.searchParams.set("length", filter.value);
      break;
    case "unmatched":
      url.searchParams.set("unmatched", "1");
      break;
  }
}

/** Reads every logbook filter criterion present in the URL params as separate single filters
 * (issue #757): the advanced search dialog sets several params at once, which compose into one
 * matching-everything filter. Accepts SvelteKit's readonly search params too, hence `Pick`. */
export function readLogbookFiltersFromParams(params: Pick<URLSearchParams, "get">): LogbookFilter[] {
  const filters: LogbookFilter[] = [];
  const push = (filter: LogbookFilter | undefined) => {
    if (filter) filters.push(filter);
  };
  const style = params.get("style") ?? undefined;
  const label = params.get("label") ?? undefined;
  const bin = params.get("bin");
  if (bin) push({ kind: "bin", value: bin, ...(style && { style }), ...(label && { label }) });
  const grade = params.get("grade");
  if (grade) push({ kind: "grade", value: grade, ...(style && { style }) });
  const period = params.get("period");
  if (period) push({ kind: "period", value: period, ...(style && { style }) });
  const day = params.get("day");
  if (day) push({ kind: day.includes(",") ? "days" : "day", value: day });
  const since = params.get("since");
  const until = params.get("until");
  if (since && until) push({ kind: "range", value: `${since}/${until}` });
  const bbox = params.get("bbox");
  if (bbox) push({ kind: "area", value: bbox });
  const styles = params.get("styles");
  if (styles) push({ kind: "style", value: styles });
  const weekday = params.get("weekday");
  if (weekday) push({ kind: "weekday", value: weekday });
  const ascent = params.get("ascent");
  if (ascent) push({ kind: "ascent", value: ascent });
  const outcome = params.get("outcome");
  if (outcome) push({ kind: "outcome", value: outcome });
  if (params.get("unrated")) push({ kind: "unrated", value: "1" });
  if (params.get("rated")) push({ kind: "rated", value: "1" });
  const length = params.get("length");
  if (length) push({ kind: "length", value: length });
  if (params.get("unmatched")) push({ kind: "unmatched", value: "1" });
  const text = params.get("q");
  if (text) push({ kind: "text", value: text });
  return filters;
}

/** Reads the active logbook filter back from the URL params, falling back to the legacy
 * `tickFilter` blob so previously shared links keep working (issue #407). One criterion returns
 * as a single filter; several at once (the advanced dialog, issue #757) compose into a "search"
 * filter carrying the params it was built from. */
export function readLogbookFilterFromParams(params: Pick<URLSearchParams, "get">): LogbookFilter | undefined {
  const filters = readLogbookFiltersFromParams(params);
  if (filters.length === 0) return parseLogbookFilter(params.get("tickFilter"));
  if (filters.length === 1) return filters[0];
  const combined = new URLSearchParams();
  for (const key of FILTER_PARAM_KEYS) {
    const value = params.get(key);
    if (value) combined.set(key, value);
  }
  return { kind: "search", value: combined.toString() };
}

export function toggleLogbookFilter(
  current: LogbookFilter | undefined,
  next: LogbookFilter,
): LogbookFilter | undefined {
  return serializeLogbookFilter(current) === serializeLogbookFilter(next) ? undefined : next;
}

/** Writes the filter to the URL without its text criterion, keeping the other sub-criteria of a
 * composite: the quick search input of the sticky bar rewrites only the text part (issue #752) */
export function writeLogbookFilterWithoutText(filter: LogbookFilter | undefined, url: URL): void {
  writeLogbookFilterToParams(undefined, url);
  if (!filter || filter.kind === "text") return;
  if (filter.kind !== "search") {
    writeLogbookFilterToParams(filter, url);
    return;
  }
  for (const part of readLogbookFiltersFromParams(new URLSearchParams(filter.value))) {
    if (part.kind !== "text") writeLogbookFilterToParams(part, url);
  }
}

/** Matches one single-criterion filter; the composite "search" filter evaluates every
 * sub-criterion with this (issue #757) */
function matchesSingleFilter(
  tick: TickRecord,
  meta: TickChartMeta,
  filter: LogbookFilter,
): boolean {
  const date = tick.climbedAt?.slice(0, 10);
  switch (filter.kind) {
    case "grade":
      return (
        !!meta.grade &&
        gradeKey(meta.grade) === filter.value &&
        (!filter.style || (meta.style ?? "unknown") === filter.style)
      );
    case "bin": {
      // A grade bin selected in the difficulty histograms: value is "min-max" over the grade
      // reference ranking (issue #413)
      if (meta.gradeRef === undefined) return false;
      const [min = 0, max = 0] = filter.value.split("-").map(Number);
      const inBin = meta.gradeRef > min && meta.gradeRef <= max;
      return inBin && (!filter.style || (meta.style ?? "unknown") === filter.style);
    }
    case "period": {
      const period = filter.value.length === 4 ? date?.slice(0, 4) : date?.slice(0, 7);
      return period === filter.value && (!filter.style || (meta.style ?? "unknown") === filter.style);
    }
    case "weekday":
      return date !== undefined && String((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) === filter.value;
    case "ascent":
      return tickStyle(tick) === filter.value;
    case "outcome":
      return (tick.outcome ?? "send") === filter.value;
    case "unrated":
      return meta.rated !== true;
    case "rated":
      return meta.rated === true;
    case "length":
      return filter.value === "1" ? meta.length !== undefined : meta.length === undefined;
    case "unmatched":
      return !tick.subject;
    case "style":
      // One or more climbing styles (the advanced dialog multi-select, issue #757)
      return filter.value.split(",").includes(meta.style ?? "unknown");
    case "text": {
      // Quick search over the route name, the manual name and the comment (issue #752)
      const needle = filter.value.trim().toLowerCase();
      if (!needle) return true;
      return [meta.name, tick.name, tick.comment]
        .filter((part): part is string => !!part)
        .some((part) => part.toLowerCase().includes(needle));
    }
    case "day":
      return date === filter.value;
    case "days": {
      // One or more selected days, comma-separated (issue #747)
      return date !== undefined && filter.value.split(",").includes(date);
    }
    case "range": {
      const [start = "", end = ""] = filter.value.split("/");
      return date !== undefined && date >= start && date <= end;
    }
    case "area": {
      const coordinates = meta.coordinates;
      if (!coordinates) return false;
      const [minLon = 0, minLat = 0, maxLon = 0, maxLat = 0] = filter.value.split(",").map(Number);
      return (
        coordinates.lon >= minLon &&
        coordinates.lon <= maxLon &&
        coordinates.lat >= minLat &&
        coordinates.lat <= maxLat
      );
    }
    case "search":
      // Handled by the caller, which evaluates every sub-criterion through this
      return true;
  }
}

export function matchesLogbookFilter(
  tick: TickRecord,
  meta: TickChartMeta,
  filter: LogbookFilter | undefined,
): boolean {
  if (!filter) return true;
  if (filter.kind === "search") {
    // A composite of several criteria set together (the advanced dialog, issue #757): all match
    const params = new URLSearchParams(filter.value);
    return readLogbookFiltersFromParams(params).every((part) => matchesSingleFilter(tick, meta, part));
  }
  return matchesSingleFilter(tick, meta, filter);
}

export function logbookFilterLabel(filter: LogbookFilter): string {
  if (filter.kind === "search") {
    // One label per sub-criterion, joined like the active-search chips of the world search
    return readLogbookFiltersFromParams(new URLSearchParams(filter.value))
      .map((part) => logbookFilterLabel(part))
      .join(" · ");
  }
  if (filter.kind === "text") return `“${filter.value.trim()}”`;
  if (filter.kind === "grade") {
    return filter.style ? `${filter.style}: ${filter.value.replace(":", " · ")}` : filter.value.replace(":", " · ");
  }
  if (filter.kind === "bin") {
    return filter.label ? `${filter.style ? `${filter.style}: ` : ""}${filter.label}` : filter.value;
  }
  if (filter.kind === "period") return filter.style ? `${filter.value} · ${filter.style}` : filter.value;
  if (filter.kind === "style") {
    return filter.value
      .split(",")
      .map((style) => style.trim().replaceAll("_", " "))
      .join(", ");
  }
  if (filter.kind === "days") {
    const days = filter.value.split(",");
    return days.length === 1 ? days[0]! : `${days.length} days`;
  }
  if (filter.kind === "range") return filter.value.replace("/", " → ");
  if (filter.kind === "area") return "Map selection";
  if (filter.kind === "outcome") return filter.value === "attempt" ? "Attempts" : "Sends";
  if (filter.kind === "rated") return "With a rating";
  if (filter.kind === "unrated") return "No star rating";
  if (filter.kind === "length") return filter.value === "1" ? "With a length" : "Without a length";
  if (filter.kind === "unmatched") return "Not matched to OSM";
  if (filter.kind === "weekday") {
    return ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][
      Number(filter.value)
    ]!;
  }
  return filter.value.replaceAll("_", " ");
}
