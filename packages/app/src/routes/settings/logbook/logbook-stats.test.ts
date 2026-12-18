import { describe, expect, it } from "vitest";
import type { LogbookTickDatum } from "./logbook-stats.js";
import {
  calendarDays,
  calendarMonthMarks,
  calendarYears,
  distanceStats,
  longestStreak,
  sendPoints,
  weekdayCounts,
} from "./logbook-stats.js";
import { matchesLogbookFilter, parseLogbookFilter, serializeLogbookFilter } from "./logbook-filter.js";

function datum(id: number, date: string, options: Partial<LogbookTickDatum> = {}): LogbookTickDatum {
  return {
    id: String(id),
    tick: { subject: { type: "node", id }, climbedAt: `${date}T12:00:00Z` },
    ...options,
  };
}

describe("logbook stats", () => {
  it("computes calendar days per year and weekday counts (issue #674)", () => {
    const data = [datum(1, "2026-12-01"), datum(2, "2026-12-01"), datum(3, "2026-12-02")];
    const calendar = calendarDays(data, 2026);
    // One year at a time: the whole calendar year, aligned on whole weeks (Mondays). January 1st
    // 2026 is a Thursday, so the grid starts on Dec 29th 2025, and the last week is partial.
    expect(calendar[0]!.key).toBe("2025-12-29");
    expect(calendar.at(-1)!.key).toBe("2026-12-31");
    expect(calendar).toHaveLength(368);
    expect(calendar.find((day) => day.key === "2026-12-01")).toMatchObject({ count: 2 });
    expect(calendar.find((day) => day.key === "2026-12-02")).toMatchObject({ count: 1 });
    expect(weekdayCounts(data)[1]?.count).toBe(2);
  });

  it("offers every logged year plus the current one, newest first (issue #674)", () => {
    const data = [datum(1, "2024-07-14"), datum(2, "2026-12-01")];
    expect(calendarYears(data, new Date("2026-12-02T00:00:00Z"))).toEqual([2026, 2024]);
    expect(calendarYears([], new Date("2026-12-02T00:00:00Z"))).toEqual([2026]);
  });

  it("marks every month of the displayed year exactly once (issue #689)", () => {
    const data = [datum(1, "2026-11-05")];
    const calendar = calendarDays(data, 2026);
    const marks = calendarMonthMarks(calendar, 2026);
    // January 1st 2026 is a Thursday, so the grid starts with the trailing days of December 2025:
    // a mark for them would share week 0 with January and crash the keyed each on the duplicate key
    expect(marks[0]).toMatchObject({ label: "Jan" });
    expect(marks).toHaveLength(12);
    const weeks = marks.map((mark) => mark.week);
    expect(new Set(weeks).size).toBe(weeks.length);
  });

  it("counts distance for sends and unique routes without lengths", () => {
    const data = [
      datum(1, "2026-01-01", { length: 20 }),
      datum(1, "2026-01-02"),
      datum(1, "2026-01-03"),
      datum(2, "2026-01-04", { tick: { subject: { type: "node", id: 2 }, climbedAt: "2026-01-04", outcome: "attempt" } }),
    ];
    expect(distanceStats(data)).toEqual({ meters: 20, missingRoutes: 1 });
  });

  it("finds the longest consecutive climbing streak with its range (issue #620)", () => {
    const data = [
      datum(1, "2026-01-01"),
      datum(2, "2026-01-02"),
      datum(3, "2026-01-04"),
      datum(4, "2026-01-05"),
      datum(5, "2026-01-06"),
    ];
    expect(longestStreak(data)).toEqual({ days: 3, start: "2026-01-04", end: "2026-01-06" });
    expect(longestStreak([])).toEqual({ days: 0 });
  });

  it("places every send at its own date, not bucketed per period (issue #454)", () => {
    const data = [
      datum(1, "2026-01-01", { grade: { scale: "French", v: "6a" }, gradeRef: 300, routeStyle: "sport" }),
      datum(2, "2026-01-20", { grade: { scale: "French", v: "6b" }, gradeRef: 320, routeStyle: "sport" }),
      // Attempts and ticks without a grade cannot be placed on the graph
      datum(3, "2026-01-25", { grade: { scale: "French", v: "7a" }, gradeRef: 380, routeStyle: "sport" }),
    ];
    data[2]!.tick.outcome = "attempt";
    expect(sendPoints(data)).toEqual([
      { date: "2026-01-01", reference: 300, grade: "6a", ascent: "redpoint", style: "sport" },
      { date: "2026-01-20", reference: 320, grade: "6b", ascent: "redpoint", style: "sport" },
    ]);
  });

  it("carries the route name into the send points for the hover tooltip (issue #485)", () => {
    const data = [
      datum(1, "2026-01-01", {
        name: "Grey Arete",
        grade: { scale: "French", v: "6a" },
        gradeRef: 300,
        routeStyle: "trad",
      }),
    ];
    expect(sendPoints(data)).toEqual([
      { date: "2026-01-01", reference: 300, grade: "6a", ascent: "redpoint", style: "trad", name: "Grey Arete" },
    ]);
  });
});

describe("logbook filters", () => {
  it("round-trips filters and matches dates, grades, and styles", () => {
    const filter = { kind: "period", value: "2026-01", style: "sport" } as const;
    expect(parseLogbookFilter(serializeLogbookFilter(filter))).toEqual(filter);
    expect(
      matchesLogbookFilter(
        datum(1, "2026-01-10").tick,
        { grade: { scale: "French", v: "6a" }, gradeRef: 300, style: "sport" },
        filter,
      ),
    ).toBe(true);
  });

  it("matches the climbs without an OSM match (issue #620)", () => {
    const filter = { kind: "unmatched", value: "1" } as const;
    expect(parseLogbookFilter(serializeLogbookFilter(filter))).toEqual(filter);
    expect(matchesLogbookFilter({ subject: undefined } as never, {}, filter)).toBe(true);
    expect(matchesLogbookFilter(datum(1, "2026-01-10").tick, {}, filter)).toBe(false);
  });
});
