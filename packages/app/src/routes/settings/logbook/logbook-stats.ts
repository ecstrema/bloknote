import type { TickRecord, TickStyle } from "@bloknote/common";
import type { Grade } from "#lib/types.js";
import { tickStyle } from "./logbook-filter.js";

export interface LogbookTickDatum {
  id: string;
  tick: TickRecord;
  grade?: Grade;
  gradeRef?: number;
  routeStyle?: string;
  /** Route name resolved from the local database, or the manual name of a subject-less tick */
  name?: string;
  length?: number;
  coordinates?: { lat: number; lon: number };
  /** Whether the tick's route carries a star rating; subject-less ticks cannot (issue #514) */
  rated?: boolean;
  /** Resolved route metadata for the shared world-search criteria (issue #777) */
  type?: string;
  slug?: string;
  tags?: Record<string, string>;
  bookmarked?: boolean;
  commented?: boolean;
}

export interface CountDatum {
  key: string;
  label: string;
  count: number;
}

/** Quality order of the ascent styles in the log types chart, from the cleanest send to the
 * abandon (issue #771) */
const ASCENT_ORDER = ["onsight", "flash", "redpoint", "pinkpoint", "attempt", "bailed"];

const ascentRank = (kind: string) => {
  const index = ASCENT_ORDER.indexOf(kind);
  return index === -1 ? ASCENT_ORDER.length : index;
};

export function ascentCounts(data: LogbookTickDatum[]): CountDatum[] {
  const counts = new Map<string, number>();
  for (const item of data) counts.set(tickStyle(item.tick), (counts.get(tickStyle(item.tick)) ?? 0) + 1);
  // The bars keep the quality order whatever the logs' order (issue #771)
  return [...counts]
    .map(([key, count]) => ({ key, label: key, count }))
    .sort((a, b) => ascentRank(a.key) - ascentRank(b.key));
}

export function styleCounts(data: LogbookTickDatum[]): CountDatum[] {
  const counts = new Map<string, number>();
  for (const item of data) {
    const style = item.routeStyle ?? "unknown";
    counts.set(style, (counts.get(style) ?? 0) + 1);
  }
  // "unknown" last (issue #754); the known styles keep their insertion order
  return [...counts]
    .map(([key, count]) => ({ key, label: key.replaceAll("_", " "), count }))
    .sort((a, b) => (a.key === "unknown" ? 1 : 0) - (b.key === "unknown" ? 1 : 0));
}

export function weekdayCounts(data: LogbookTickDatum[]): CountDatum[] {
  // Weekday names in the user's language: 2024-01-01 was a Monday
  const format = new Intl.DateTimeFormat(undefined, { weekday: "long", timeZone: "UTC" });
  const counts = Array.from({ length: 7 }, (_, i) => ({
    key: String(i),
    label: format.format(new Date(Date.UTC(2024, 0, 1 + i))),
    count: 0,
  }));
  for (const item of data) {
    if (!item.tick.climbedAt || item.tick.outcome === "attempt") continue;
    const day = (new Date(item.tick.climbedAt).getUTCDay() + 6) % 7;
    counts[day]!.count++;
  }
  return counts;
}

export interface SendPoint {
  /** ISO day of the send, the x position of the dot (issue #454) */
  date: string;
  reference: number;
  grade: string;
  ascent: string;
  style: string;
  /** Route name, for the hover tooltip (issue #485) */
  name?: string;
}

/** One distinct color per ascent style (issue #775): a heat gradient following the quality order
 * (issue #771), from the cleanest first-try yellow through the worked redpoint red to the dark-red
 * abandon. Shared by the charts and the log-row badges (ticks-list). */
export const ASCENT_STYLE_COLORS: Record<TickStyle, string> = {
  onsight: "var(--color-yellow-500)",
  flash: "var(--color-orange-500)",
  redpoint: "var(--color-red-500)",
  pinkpoint: "var(--color-pink-500)",
  attempt: "var(--color-amber-500)",
  "to top": "var(--color-amber-500)",
  bailed: "var(--color-red-700)",
};

export function ascentColor(kind: string): string {
  return ASCENT_STYLE_COLORS[kind as TickStyle] ?? "var(--color-amber-500)";
}

/** Scatter data (issue #454): every send placed at its own date, colored by ascent style, not
 * bucketed into period maximums. Attempts and ticks without a grade cannot be placed. */
export function sendPoints(data: LogbookTickDatum[]): SendPoint[] {
  const points: SendPoint[] = [];
  for (const item of data) {
    if (!item.tick.climbedAt || item.tick.outcome === "attempt") continue;
    if (item.gradeRef === undefined || !item.grade) continue;
    points.push({
      date: item.tick.climbedAt.slice(0, 10),
      reference: item.gradeRef,
      grade: item.grade.v,
      ascent: tickStyle(item.tick),
      style: item.routeStyle ?? "unknown",
      name: item.name,
    });
  }
  return points.sort((a, b) => a.date.localeCompare(b.date));
}

/** Years offered by the activity chart's year select (issue #674): every year with logs, plus
 * the current one, newest first */
export function calendarYears(data: LogbookTickDatum[], now = new Date()): number[] {
  const years = new Set<number>([now.getUTCFullYear()]);
  for (const item of data) {
    const day = item.tick.climbedAt?.slice(0, 10);
    if (day) years.add(Number(day.slice(0, 4)));
  }
  return [...years].sort((a, b) => b - a);
}

export function calendarDays(data: LogbookTickDatum[], year: number) {
  // Ascent style of every tick per day: the calendar shows the breakdown of the hovered day (issue #506)
  const byDay = new Map<string, string[]>();
  // Route names per day, for the hover tooltip (issue #569)
  const namesByDay = new Map<string, string[]>();
  for (const item of data) {
    const day = item.tick.climbedAt?.slice(0, 10);
    if (!day) continue;
    byDay.set(day, [...(byDay.get(day) ?? []), tickStyle(item.tick)]);
    if (item.name) namesByDay.set(day, [...(namesByDay.get(day) ?? []), item.name]);
  }
  // One year at a time (issue #674): the whole calendar year, aligned on whole weeks (Mondays)
  const start = new Date(Date.UTC(year, 0, 1));
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  const end = new Date(Date.UTC(year, 11, 31));
  const total = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  return Array.from({ length: total }, (_, i) => {
    const date = new Date(start);
    date.setUTCDate(date.getUTCDate() + i);
    const key = date.toISOString().slice(0, 10);
    const kinds = byDay.get(key) ?? [];
    return {
      key,
      week: Math.floor(i / 7),
      weekday: (date.getUTCDay() + 6) % 7,
      count: kinds.length,
      kinds,
      names: namesByDay.get(key) ?? [],
    };
  });
}

/** The month separators of the activity chart: the week and weekday holding each month's first day,
 * with its name on top. The grid starts on the Monday before January 1, and those leading days belong
 * to the previous year — they must not produce a mark, or its week would collide with January's and
 * the keyed each of the calendar would crash on the duplicate key. The month number and the first
 * day's weekday drive the drawn separators (issue #747): January gets no vertical line (it would
 * separate nothing at the left edge of the grid) and a month starting on a Monday gets no
 * horizontal line (the vertical line already marks it). */
export function calendarMonthMarks(days: ReturnType<typeof calendarDays>, year: number) {
  const format = new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" });
  const marks: { week: number; weekday: number; month: number; label: string }[] = [];
  const seen = new Set<string>();
  for (const day of days) {
    if (!day.key.startsWith(`${year}-`)) continue;
    const monthKey = day.key.slice(0, 7);
    if (seen.has(monthKey)) continue;
    seen.add(monthKey);
    marks.push({
      week: day.week,
      weekday: day.weekday,
      month: Number(monthKey.slice(5, 7)),
      label: format.format(new Date(`${day.key}T00:00:00Z`)),
    });
  }
  return marks;
}

export function distanceStats(data: LogbookTickDatum[]): { meters: number; missingRoutes: number } {
  let meters = 0;
  const missing = new Set<string>();
  for (const item of data) {
    if (item.tick.outcome === "attempt") continue;
    if (item.length !== undefined) meters += item.length;
    else if (item.tick.subject) missing.add(`${item.tick.subject.type}-${item.tick.subject.id}`);
    else missing.add(item.tick.name ?? item.id);
  }
  return { meters, missingRoutes: missing.size };
}

/** The longest streak of consecutive climbing days, with its first and last day (issue #620):
 * the range is what clicking the stat filters by, and what the activity chart highlights. */
export function longestStreak(data: LogbookTickDatum[]): { days: number; start?: string; end?: string } {
  const dates = [...new Set(data.flatMap((item) => (item.tick.climbedAt ? [item.tick.climbedAt.slice(0, 10)] : [])))]
    .sort();
  let longest = 0;
  let current = 0;
  let previous: number | undefined;
  let bestStart: string | undefined;
  let bestEnd: string | undefined;
  let currentStart: string | undefined;
  for (const date of dates) {
    const value = Date.parse(`${date}T00:00:00Z`);
    if (previous !== undefined && value - previous === 86_400_000) {
      current += 1;
    } else {
      current = 1;
      currentStart = date;
    }
    if (current > longest) {
      longest = current;
      bestStart = currentStart;
      bestEnd = date;
    }
    previous = value;
  }
  return { days: longest, ...(longest > 0 ? { start: bestStart, end: bestEnd } : {}) };
}

export function heatPoints(data: LogbookTickDatum[]) {
  const points = new Map<string, { lat: number; lon: number; count: number }>();
  for (const item of data) {
    if (!item.coordinates) continue;
    const key = `${item.coordinates.lat.toFixed(5)},${item.coordinates.lon.toFixed(5)}`;
    const existing = points.get(key);
    if (existing) existing.count++;
    else points.set(key, { ...item.coordinates, count: 1 });
  }
  return [...points.values()];
}
