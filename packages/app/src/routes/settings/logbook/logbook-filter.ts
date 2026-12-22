import { attemptStyleOf, type TickRecord } from "@bloknote/common";
import { gradeTextToReference } from "#lib/data/db/grade-text.js";
import { parseTagFilter } from "#lib/data/db/tag-filter.js";
import { settings } from "#lib/data/settings.svelte.js";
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
  | "search"
  /** The shared search criteria of the world filter dialog, applied to the logs (issue #777) */
  | "types"
  | "bookmarked"
  | "commented"
  | "grademin"
  | "grademax"
  | "len"
  | "within"
  | "tag";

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
  /** Resolved route metadata for the shared world-search criteria (issue #777) */
  type?: string;
  slug?: string;
  tags?: Record<string, string>;
  /** Whether the route is bookmarked or commented in the viewed logbook (issue #777) */
  bookmarked?: boolean;
  commented?: boolean;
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
  "types",
  "bookmarked",
  "commented",
  "grademin",
  "grademax",
  "len",
  "within",
  "tag",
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
  // The shared search criteria of the world filter dialog (issue #777), with the same param
  // scheme as the sidebar search (issue #166)
  "types",
  "mine",
  "gmin",
  "gmax",
  "len",
  "within",
  "tags",
];

/** Clears every filter param, then writes one filter */
export function writeLogbookFilterToParams(filter: LogbookFilter | undefined, url: URL): void {
  for (const key of FILTER_PARAM_KEYS) url.searchParams.delete(key);
  if (filter) writeLogbookFilterPart(filter, url);
}

/** Writes one filter's params without clearing the others: composites are written part by part,
 * and a clearing write would drop the parts written before (issue #777) */
export function writeLogbookFilterPart(filter: LogbookFilter, url: URL): void {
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
    case "types":
      url.searchParams.set("types", filter.value);
      break;
    case "bookmarked":
    case "commented":
      url.searchParams.set("mine", filter.kind);
      break;
    case "grademin":
      url.searchParams.set("gmin", filter.value);
      break;
    case "grademax":
      url.searchParams.set("gmax", filter.value);
      break;
    case "len":
      url.searchParams.set("len", filter.value);
      break;
    case "within":
      url.searchParams.set("within", filter.value);
      break;
    case "tag":
      url.searchParams.set("tags", encodeURIComponent(filter.value));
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
  // The shared search criteria of the world filter dialog (issue #777), with the sidebar search's
  // param scheme (issue #166). The "ticked" premade is implied on the logbook: every entry is a log.
  const types = params.get("types");
  if (types) push({ kind: "types", value: types });
  for (const premade of params.get("mine")?.split(",").filter(Boolean) ?? []) {
    if (premade === "bookmarked") push({ kind: "bookmarked", value: "1" });
    else if (premade === "commented") push({ kind: "commented", value: "1" });
    else if (premade === "rated") push({ kind: "rated", value: "1" });
  }
  const gmin = params.get("gmin");
  if (gmin) push({ kind: "grademin", value: gmin });
  const gmax = params.get("gmax");
  if (gmax) push({ kind: "grademax", value: gmax });
  const len = params.get("len");
  if (len) push({ kind: "len", value: len });
  const within = params.get("within");
  if (within) push({ kind: "within", value: within });
  for (const tag of params.get("tags")?.split(",").filter(Boolean) ?? []) {
    push({ kind: "tag", value: decodeURIComponent(tag) });
  }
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
    writeLogbookFilterPart(filter, url);
    return;
  }
  for (const part of readLogbookFiltersFromParams(new URLSearchParams(filter.value))) {
    if (part.kind !== "text") writeLogbookFilterPart(part, url);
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
    case "types":
      // The shared world-search criteria applied to the logs (issue #777): the log's resolved
      // feature type. Unmatched logs have no type, so a type selection hides them.
      return !!meta.type && filter.value.split(",").includes(meta.type);
    case "bookmarked":
      return meta.bookmarked === true;
    case "commented":
      return meta.commented === true;
    case "grademin":
    case "grademax": {
      // Grade range typed in any scale, like the world search (issue #777): the typed text is
      // kept in the filter and converted to the reference ranking at match time
      if (meta.gradeRef === undefined) return false;
      const reference = gradeTextToReference(filter.value);
      if (reference === undefined) return true;
      return filter.kind === "grademin" ? meta.gradeRef >= reference : meta.gradeRef <= reference;
    }
    case "len": {
      // Length with a comparison operator (issue #684): the value is typed in the user's units
      // and converted to meters at match time
      if (meta.length === undefined) return false;
      const match = /^(>=|<=|=)?(.*)$/.exec(filter.value);
      const raw = (match?.[2] ?? "").trim().replace(",", ".");
      if (!raw) return true;
      const value = Number(raw);
      if (!Number.isFinite(value) || value <= 0) return true;
      const meters = settings.imperial ? value * 0.3048 : value;
      const op = (match?.[1] as ">=" | "<=" | "=" | undefined) ?? ">=";
      return op === ">=" ? meta.length >= meters : op === "<=" ? meta.length <= meters : meta.length === meters;
    }
    case "within":
      // Only the logs of routes inside the place subtree, like the world search (issue #777)
      return !!meta.slug && meta.slug.startsWith(`${filter.value}/`);
    case "tag": {
      // One tag expression against the resolved route's tags, with the database query semantics
      const parsed = parseTagFilter(filter.value);
      if (!parsed) return true;
      const actual = meta.tags?.[parsed.key];
      if (!parsed.value) return actual !== undefined && actual !== "";
      switch (parsed.op ?? "=") {
        case "=":
          return actual === parsed.value;
        case "!=":
          return actual !== undefined && actual !== parsed.value;
        case "~":
          return !!actual && actual.includes(parsed.value);
        default: {
          const number = Number(actual);
          const bound = Number(parsed.value);
          if (!Number.isFinite(number) || !Number.isFinite(bound)) return false;
          return parsed.op === ">" ? number > bound : parsed.op === "<" ? number < bound : parsed.op === "<=" ? number <= bound : number >= bound;
        }
      }
    }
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
  // The shared world-search criteria (issue #777), labeled like the world search chips
  if (filter.kind === "types") {
    return filter.value
      .split(",")
      .map((type) => (type === "route" ? "Routes" : type === "area" ? "Areas" : "Gyms"))
      .join(", ");
  }
  if (filter.kind === "bookmarked") return "Bookmarked";
  if (filter.kind === "commented") return "Commented";
  if (filter.kind === "grademin") return `≥ ${filter.value}`;
  if (filter.kind === "grademax") return `≤ ${filter.value}`;
  if (filter.kind === "len") {
    const match = /^(>=|<=|=)?(.*)$/.exec(filter.value);
    const symbol = match?.[1] === "<=" ? "≤" : match?.[1] === "=" ? "=" : "≥";
    return `Length ${symbol} ${(match?.[2] ?? "").trim()} ${settings.imperial ? "ft" : "m"}`;
  }
  if (filter.kind === "within") return `Within ${filter.value.split("/").at(-1)?.replaceAll("-", " ") ?? "place"}`;
  if (filter.kind === "tag") return filter.value;
  return filter.value.replaceAll("_", " ");
}
