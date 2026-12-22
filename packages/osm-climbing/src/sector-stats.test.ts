import { describe, expect, it } from "vitest";
import type { OsmFeature } from "osm-api";
import { allScales } from "@bloknote/holy-grade";
import {
  computeSectorStats,
  countInGradeBin,
  difficultyLevel,
  disciplineForStyle,
  getGradeBins,
  mergeSectorStats,
  styleFromGradeScale,
} from "./sector-stats.js";
import { getRelatedGradeScales } from "./osm-tags.js";

function route(id: number, tags: Record<string, string>): OsmFeature {
  return { type: "node", id, lat: 0, lon: 0, tags } as OsmFeature;
}

describe("style and grade inference (issue #413)", () => {
  it("maps grade scales to the styles they determine", () => {
    expect(styleFromGradeScale("FB")).toBe("boulder");
    expect(styleFromGradeScale("Hueco")).toBe("boulder");
    expect(styleFromGradeScale("WI")).toBe("ice");
    expect(styleFromGradeScale("Mixed")).toBe("mixed");
    expect(styleFromGradeScale("DryTooling")).toBe("dry");
    expect(styleFromGradeScale("Aid")).toBe("aid");
    expect(styleFromGradeScale("Huesler")).toBe("viaferrata");
    // Route-family scales do not tell sport from trad
    expect(styleFromGradeScale("French")).toBeUndefined();
    expect(styleFromGradeScale("unknown")).toBeUndefined();
  });

  it("maps styles to their chart disciplines", () => {
    expect(disciplineForStyle("boulder")).toBe("boulder");
    expect(disciplineForStyle("ice")).toBe("ice");
    expect(disciplineForStyle("mixed")).toBe("ice");
    expect(disciplineForStyle("dry")).toBe("ice");
    expect(disciplineForStyle("aid")).toBe("aid");
    expect(disciplineForStyle("viaferrata")).toBe("viaFerrata");
    expect(disciplineForStyle("sport")).toBe("route");
    expect(disciplineForStyle("unknown")).toBe("route");
  });

  it("pre-picks the grade scale of a styled route when adding a grade (issue #413)", () => {
    const boulder = getRelatedGradeScales({ "climbing:boulder": "yes" });
    expect(boulder[0]?.gradeType).toBe("boulder");
    const ice = getRelatedGradeScales({ "climbing:ice": "yes" });
    expect(ice[0]?.gradeType).toBe("ice");
    const sport = getRelatedGradeScales({ "climbing:sport": "yes" });
    expect(sport[0]?.gradeType).toBe("route");
  });
});

describe("computeSectorStats", () => {
  it("computes route/boulder/ice category counts and sport/trad/unknown splits", () => {
    const features: OsmFeature[] = [
      route(1, { sport: "climbing", climbing: "route_bottom", "climbing:sport": "yes", "climbing:grade:french": "7a" }),
      route(2, { sport: "climbing", climbing: "route_bottom", "climbing:trad": "yes", "climbing:grade:french": "6a" }),
      route(3, { sport: "climbing", climbing: "route_bottom", "climbing:mixed": "yes", "climbing:grade:french": "6a" }),
      route(4, { sport: "climbing", climbing: "route_bottom", "climbing:grade:french": "6a" }),
      route(5, { sport: "climbing", climbing: "boulder", "climbing:grade:fb": "6A" }),
      route(6, { sport: "climbing", climbing: "route_bottom", "climbing:ice": "yes", "climbing:grade:ice": "WI4" }),
      route(7, { sport: "climbing", climbing: "route_bottom", name: "Project" }),
    ];

    const stats = computeSectorStats(features);
    expect(stats.total).toBe(7);
    expect(stats.ungraded).toBe(2);
    expect(stats.disciplines.map((d) => [d.type, d.total])).toEqual([
      ["route", 4],
      ["boulder", 1],
      ["ice", 2],
    ]);
    expect(stats.disciplines.flatMap((d) => d.styles.map((t) => [t.style, t.total]))).toEqual([
      ["sport", 1],
      ["trad", 1],
      ["unknown", 2],
      ["boulder", 1],
      ["mixed", 1],
      ["ice", 1],
    ]);
  });

  it("classifies mixed (M-graded) routes as the mixed style", () => {
    const features: OsmFeature[] = [
      route(1, { sport: "climbing", climbing: "route_bottom", "climbing:mixed": "yes", "climbing:grade:mixed": "M2" }),
      route(2, {
        sport: "climbing",
        climbing: "route_bottom",
        "climbing:trad": "yes",
        "climbing:mixed": "yes",
        "climbing:grade:french": "6a",
      }),
    ];
    const stats = computeSectorStats(features);
    expect(stats.disciplines.find((d) => d.type === "ice")?.total).toBe(2);
    expect(stats.disciplines.find((d) => d.type === "ice")?.styles.map((t) => [t.style, t.total])).toEqual([
      ["mixed", 2],
    ]);
  });

  it("keeps unknown route styles atop the route stack and omits unknown non-route styles from charts", () => {
    const routeStats = computeSectorStats([
      route(8, { sport: "climbing", climbing: "route_bottom", "climbing:grade:french": "6a" }),
      route(9, { sport: "climbing", climbing: "route_bottom", "climbing:sport": "yes", "climbing:grade:french": "6a" }),
      route(10, { sport: "climbing", highway: "via_ferrata", via_ferrata_scale: "K3" }),
      route(11, { sport: "climbing", climbing: "route_bottom", "climbing:grade:french": "6a" }),
    ]);
    const routes = routeStats.disciplines.find((entry) => entry.type === "route")!;
    const unknownRoute = routes.styles.at(-1)!;
    expect(unknownRoute.style).toBe("unknown");
    expect(Object.values(unknownRoute.grades).reduce((sum, count) => sum + count, 0)).toBe(2);
    const viaFerrata = routeStats.disciplines.find((entry) => entry.type === "viaFerrata")!;
    expect(viaFerrata.styles.every((style) => style.style !== "unknown")).toBe(true);
  });

  it("counts gyms separately from climbing charts", () => {
    const gym = route(13, {
      sport: "climbing",
      leisure: "sports_centre",
      name: "Gym",
    });
    const stats = computeSectorStats([gym]);
    expect(stats.gyms).toBe(1);
    expect(stats.total).toBe(0);
    expect(stats.disciplines).toEqual([]);
  });

  it("shows an aid-and-trad climb in both aid and route distributions", () => {
    const stats = computeSectorStats([
      route(14, {
        sport: "climbing",
        climbing: "route_bottom",
        "climbing:trad": "yes",
        "climbing:aid": "yes",
        "climbing:grade:french": "7a",
        "climbing:grade:aid": "A2",
      }),
    ]);
    const routeStats = stats.disciplines.find((entry) => entry.type === "route")!;
    const aidStats = stats.disciplines.find((entry) => entry.type === "aid")!;
    expect(routeStats.total).toBe(1);
    expect(routeStats.styles.find((entry) => entry.style === "trad")?.grades).not.toEqual({});
    expect(aidStats.total).toBe(1);
    expect(aidStats.styles.find((entry) => entry.style === "aid")?.grades).not.toEqual({});
    expect(stats.total).toBe(1);
  });

  it("shows a trad boulder as boulder and trad route memberships", () => {
    const stats = computeSectorStats([
      route(15, {
        sport: "climbing",
        climbing: "boulder",
        "climbing:trad": "yes",
        "climbing:grade:french": "7a",
        "climbing:grade:fb": "6B",
      }),
    ]);
    const boulder = stats.disciplines.find((entry) => entry.type === "boulder")!;
    const routeStats = stats.disciplines.find((entry) => entry.type === "route")!;
    expect(boulder.styles.map((style) => style.style)).toEqual(["boulder"]);
    expect(routeStats.styles.map((style) => style.style)).toEqual(["trad"]);
    expect(boulder.total).toBe(1);
    expect(routeStats.total).toBe(1);
    expect(stats.total).toBe(1);
  });

  it("emits at most one style membership per discipline", () => {
    const stats = computeSectorStats([
      route(16, {
        sport: "climbing",
        climbing: "route_bottom",
        highway: "via_ferrata",
        "climbing:trad": "yes",
        via_ferrata_scale: "K3",
        "climbing:grade:french": "6a",
      }),
    ]);
    for (const discipline of stats.disciplines) {
      expect(new Set(discipline.styles.map((style) => style.style)).size).toBe(discipline.styles.length);
    }
  });

  it("uses the discipline as the style for via ferrata grade tags", () => {
    const stats = computeSectorStats([
      route(12, { sport: "climbing", climbing: "route_bottom", via_ferrata_scale: "K3" }),
    ]);
    const viaFerrata = stats.disciplines.find((entry) => entry.type === "viaFerrata");
    expect(viaFerrata?.styles.map((entry) => entry.style)).toEqual(["viaferrata"]);
    expect(Object.values(viaFerrata!.styles[0]!.grades)).toEqual([1]);
  });

  it("recognizes route relations tagged as via ferratas", () => {
    const stats = computeSectorStats([
      route(18, {
        type: "route",
        route: "via_ferrata",
        via_ferrata_scale: "K3",
      }),
    ]);
    const viaFerrata = stats.disciplines.find((entry) => entry.type === "viaFerrata")!;
    expect(viaFerrata.styles.map((entry) => entry.style)).toEqual(["viaferrata"]);
    expect(stats.total).toBe(1);
  });

  it("builds the requested French and YDS families", () => {
    expect(getGradeBins("French").map((bin) => bin.label)).toEqual(["≤4", "5", "6", "7", "≥8"]);
    expect(getGradeBins("YDS").map((bin) => bin.label)).toEqual([
      "≤5.8",
      "5.9",
      "5.10",
      "5.11",
      "5.12",
      "5.13",
      "≥5.14",
    ]);
  });

  it("counts each graded rank once in its display-scale bin", () => {
    const stats = computeSectorStats([
      route(1, { sport: "climbing", climbing: "route_bottom", "climbing:grade:french": "4c+" }),
      route(2, { sport: "climbing", climbing: "route_bottom", "climbing:grade:french": "5a" }),
      route(3, { sport: "climbing", climbing: "route_bottom", "climbing:grade:french": "8a" }),
    ]);
    const routeStats = stats.disciplines.find((discipline) => discipline.type === "route")!;
    expect(getGradeBins("French").map((bin) => countInGradeBin(routeStats, bin))).toEqual([1, 1, 0, 0, 1]);
  });

  it("merges cached child aggregates without changing style or rank counts", () => {
    const left = computeSectorStats([
      route(1, { sport: "climbing", climbing: "route_bottom", "climbing:grade:yds": "5.10a" }),
    ]);
    const right = computeSectorStats([
      route(2, { sport: "climbing", climbing: "route_bottom", "climbing:trad": "yes", "climbing:grade:yds": "5.10a" }),
    ]);
    const merged = mergeSectorStats([left, right]);
    const routeStats = merged.disciplines.find((discipline) => discipline.type === "route")!;
    expect(merged.total).toBe(2);
    expect(routeStats.styles.map((style) => [style.style, style.total])).toEqual([
      ["trad", 1],
      ["unknown", 1],
    ]);
    expect(countInGradeBin(routeStats, getGradeBins("YDS")[2]!)).toBe(2);
  });

  it("normalizes legacy discipline/style mismatches while merging", () => {
    const legacy = computeSectorStats([
      route(17, { sport: "climbing", climbing: "boulder", "climbing:grade:fb": "6A" }),
    ]);
    legacy.disciplines[0]!.styles[0]!.style = "trad";
    const merged = mergeSectorStats([legacy]);
    const boulder = merged.disciplines.find((entry) => entry.type === "boulder")!;
    expect(boulder.styles.map((style) => style.style)).toEqual(["boulder"]);
    expect(merged.total).toBe(1);
  });

  it("provides ordered bins for every non-danger primary scale", () => {
    for (const scale of allScales.filter((entry) => entry.gradeType !== "danger")) {
      const bins = getGradeBins(scale.id);
      expect(bins.length).toBeGreaterThan(0);
      expect(bins.at(-1)?.max).toBe(Infinity);
      expect(bins.every((bin, index) => index === 0 || bin.min === bins[index - 1]?.max)).toBe(true);
    }
  });
});

describe("difficulty levels (issue #762 followup)", () => {
  it("aggregates the grades of every system on its own checkpoints", () => {
    // WI4 and WI5 are hard ice climbs, M7 a hard mixed one: their raw ranks (14, 17, 23) sit far
    // below the route scale's beginner checkpoint (40), so they must not be compared to it
    expect(difficultyLevel(14, "ice")).toBe(2);
    expect(difficultyLevel(17, "ice")).toBe(2);
    expect(difficultyLevel(23, "ice")).toBe(3);
    // The route checkpoints land on 40/60/80/100: 6a (rank 61) is advanced, 8a (87) pro territory
    expect(difficultyLevel(40, "route")).toBe(0);
    expect(difficultyLevel(60, "route")).toBe(1);
    expect(difficultyLevel(80, "route")).toBe(2);
    expect(difficultyLevel(100, "route")).toBe(3);
    expect(difficultyLevel(101, "route")).toBe(4);
    // Boulder grades aggregate on the boulder checkpoints (6A, rank 61, is intermediate)
    expect(difficultyLevel(37, "boulder")).toBe(0);
    expect(difficultyLevel(38, "boulder")).toBe(1);
  });
});
