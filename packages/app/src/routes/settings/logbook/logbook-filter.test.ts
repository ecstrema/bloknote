import { describe, expect, it } from "vitest";
import {
  matchesLogbookFilter,
  readLogbookFilterFromParams,
  writeLogbookFilterToParams,
  type LogbookFilter,
} from "./logbook-filter.js";
import type { TickRecord } from "@bloknote/common";

const tick: TickRecord = { climbedAt: "2026-06-15T10:00:00Z" } as TickRecord;

const meta = {
  grade: { scale: "fb", v: "7a" } as never,
  gradeRef: 500,
  style: "sport",
  coordinates: { lat: 45, lon: 5 },
};

describe("matchesLogbookFilter", () => {
  it("matches a grade, optionally restricted to a route style", () => {
    const filter: LogbookFilter = { kind: "grade", value: "fb:7a", style: "sport" };
    expect(matchesLogbookFilter(tick, meta, filter)).toBe(true);
    expect(matchesLogbookFilter(tick, { ...meta, style: "trad" }, filter)).toBe(false);
  });

  it("matches selected days (issue #747)", () => {
    const filter: LogbookFilter = { kind: "days", value: "2026-06-15,2026-06-20" };
    expect(matchesLogbookFilter(tick, meta, filter)).toBe(true);
    expect(matchesLogbookFilter({ ...tick, climbedAt: "2026-06-16T10:00:00Z" } as TickRecord, meta, filter)).toBe(
      false,
    );
  });

  it("matches a date range", () => {
    const filter: LogbookFilter = { kind: "range", value: "2026-06-01/2026-06-30" };
    expect(matchesLogbookFilter(tick, meta, filter)).toBe(true);
    expect(
      matchesLogbookFilter({ ...tick, climbedAt: "2026-07-01T10:00:00Z" } as TickRecord, meta, filter),
    ).toBe(false);
  });

  it("matches coordinates inside the selected map area", () => {
    const filter: LogbookFilter = { kind: "area", value: "4,44,6,46" };
    expect(matchesLogbookFilter(tick, meta, filter)).toBe(true);
    expect(matchesLogbookFilter(tick, { ...meta, coordinates: { lat: 47, lon: 5 } }, filter)).toBe(false);
    expect(matchesLogbookFilter(tick, { ...meta, coordinates: undefined }, filter)).toBe(false);
  });

  it("matches the rated, unrated, and length stat filters (issue #673)", () => {
    const rated: LogbookFilter = { kind: "rated", value: "1" };
    expect(matchesLogbookFilter(tick, { ...meta, rated: true }, rated)).toBe(true);
    expect(matchesLogbookFilter(tick, { ...meta, rated: false }, rated)).toBe(false);
    const unrated: LogbookFilter = { kind: "unrated", value: "1" };
    expect(matchesLogbookFilter(tick, { ...meta, rated: false }, unrated)).toBe(true);
    expect(matchesLogbookFilter(tick, { ...meta, rated: true }, unrated)).toBe(false);
    const withLength: LogbookFilter = { kind: "length", value: "1" };
    expect(matchesLogbookFilter(tick, { ...meta, length: 20 }, withLength)).toBe(true);
    expect(matchesLogbookFilter(tick, meta, withLength)).toBe(false);
    const withoutLength: LogbookFilter = { kind: "length", value: "0" };
    expect(matchesLogbookFilter(tick, meta, withoutLength)).toBe(true);
    expect(matchesLogbookFilter(tick, { ...meta, length: 20 }, withoutLength)).toBe(false);
  });

  it("matches the quick text search over names and comments (issue #752)", () => {
    const filter: LogbookFilter = { kind: "text", value: "cave" };
    expect(matchesLogbookFilter(tick, { ...meta, name: "The Cave Route" }, filter)).toBe(true);
    expect(matchesLogbookFilter({ ...tick, name: "Caveillou" } as TickRecord, meta, filter)).toBe(true);
    expect(matchesLogbookFilter({ ...tick, comment: "Watch the cave traverse" } as TickRecord, meta, filter)).toBe(
      true,
    );
    expect(matchesLogbookFilter(tick, { ...meta, name: "The Wall" }, filter)).toBe(false);
  });

  it("matches a composite search filter only when every criterion matches (issue #757)", () => {
    const filter: LogbookFilter = {
      kind: "search",
      value: new URLSearchParams({ q: "cave", styles: "sport", weekday: "0" }).toString(),
    };
    // 2026-06-15 was a Monday, the tick is a sport climb named The Cave Route
    expect(matchesLogbookFilter(tick, { ...meta, name: "The Cave Route" }, filter)).toBe(true);
    expect(matchesLogbookFilter(tick, { ...meta, name: "The Wall" }, filter)).toBe(false);
    expect(matchesLogbookFilter(tick, { ...meta, name: "The Cave Route", style: "trad" }, filter)).toBe(false);
    expect(
      matchesLogbookFilter({ ...tick, climbedAt: "2026-06-16T10:00:00Z" } as TickRecord, { ...meta, name: "The Cave Route" }, filter),
    ).toBe(false);
  });
});

describe("logbook filter URL params (issue #407)", () => {
  function roundtrip(filter: LogbookFilter): LogbookFilter | undefined {
    const url = new URL("https://bloknote.example/settings/logbook");
    writeLogbookFilterToParams(filter, url);
    return readLogbookFilterFromParams(url.searchParams);
  }

  it("round-trips every filter kind as individual params", () => {
    expect(roundtrip({ kind: "day", value: "2026-06-15" })).toEqual({ kind: "day", value: "2026-06-15" });
    expect(roundtrip({ kind: "days", value: "2026-06-15,2026-06-20" })).toEqual({
      kind: "days",
      value: "2026-06-15,2026-06-20",
    });
    expect(roundtrip({ kind: "range", value: "2026-06-01/2026-06-30" })).toEqual({
      kind: "range",
      value: "2026-06-01/2026-06-30",
    });
    expect(roundtrip({ kind: "area", value: "4,44,6,46" })).toEqual({ kind: "area", value: "4,44,6,46" });
    expect(roundtrip({ kind: "style", value: "trad" })).toEqual({ kind: "style", value: "trad" });
    expect(roundtrip({ kind: "grade", value: "fb:7a", style: "sport" })).toEqual({
      kind: "grade",
      value: "fb:7a",
      style: "sport",
    });
    expect(roundtrip({ kind: "bin", value: "540-570", style: "sport", label: "5 · 5c+/6a" })).toEqual({
      kind: "bin",
      value: "540-570",
      style: "sport",
      label: "5 · 5c+/6a",
    });
    expect(roundtrip({ kind: "period", value: "2026-06" })).toEqual({ kind: "period", value: "2026-06" });
    expect(roundtrip({ kind: "weekday", value: "2" })).toEqual({ kind: "weekday", value: "2" });
    expect(roundtrip({ kind: "ascent", value: "redpoint" })).toEqual({ kind: "ascent", value: "redpoint" });
    expect(roundtrip({ kind: "rated", value: "1" })).toEqual({ kind: "rated", value: "1" });
    expect(roundtrip({ kind: "length", value: "1" })).toEqual({ kind: "length", value: "1" });
    expect(roundtrip({ kind: "length", value: "0" })).toEqual({ kind: "length", value: "0" });
  });

  it("clears every filter param when the filter is removed", () => {
    const url = new URL("https://bloknote.example/settings/logbook?day=2026-06-15&grade=fb:7a&style=sport");
    writeLogbookFilterToParams(undefined, url);
    expect([...url.searchParams.keys()]).toHaveLength(0);
  });

  it("reads the legacy tickFilter blob so old shared links keep working", () => {
    expect(readLogbookFilterFromParams(new URLSearchParams("tickFilter=day|2026-06-15||"))).toEqual({
      kind: "day",
      value: "2026-06-15",
    });
  });

  it("composes several params into one search filter and round-trips it (issue #757)", () => {
    const composed = readLogbookFilterFromParams(new URLSearchParams({ q: "cave", styles: "sport", weekday: "0" }));
    expect(composed?.kind).toBe("search");
    expect(roundtrip(composed!)).toEqual(composed);
  });
});
