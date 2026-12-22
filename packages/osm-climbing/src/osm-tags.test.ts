import { describe, expect, it } from "vitest";
import type { OsmFeature } from "osm-api";
import {
  areaClimbingValues,
  featureToTypeOSM,
  getClimbingStyles,
  getEmail,
  getGrade,
  getGradeReference,
  getLength,
  getPhone,
  getRelatedGradeScales,
  getTagRule,
  isProjectRoute,
  isViaFerrata,
  parseClimbingLength,
  routeClimbingValues,
  scaleIdToTag,
} from "./osm-tags";

function feature(tags: Record<string, string>): OsmFeature {
  return { type: "node", id: 1, lat: 0, lon: 0, tags } as OsmFeature;
}

/** Applies a value to a tag rule, skipping the deprecated-tag entries which are not callable */
function callRule(rule: ReturnType<typeof getTagRule>, value: string): boolean | undefined {
  return typeof rule === "function" ? rule(value) : undefined;
}

describe("featureToTypeOSM", () => {
  it.each([
    "route_bottom",
    "route_top",
    "route",
    "route_start",
    "abseil_route",
    "abseil",
    "toprope",
    "drytooling",
    "via_ferrata",
  ])("classifies climbing=%s as a route", (climbing) => {
    expect(featureToTypeOSM(feature({ climbing }))).toBe("route");
  });

  it.each(["boulder", "bouldering"])("classifies climbing=%s as an area", (climbing) => {
    expect(featureToTypeOSM(feature({ climbing }))).toBe("area");
  });

  it("prefers route classification for mixed route and boulder values", () => {
    expect(featureToTypeOSM(feature({ climbing: "route; boulder" }))).toBe("route");
  });

  it.each(["sports_centre", "sports_hall", "fitness_centre", "sport_centre"])(
    "classifies sport=climbing at leisure=%s as a gym",
    (leisure) => {
      expect(featureToTypeOSM(feature({ leisure, sport: "climbing" }))).toBe("gym");
    },
  );

  it("classifies highway=via_ferrata as a route", () => {
    expect(featureToTypeOSM(feature({ highway: "via_ferrata", name: "Via Ferrata" }))).toBe("route");
    expect(featureToTypeOSM(feature({ highway: "via_ferrata", climbing: "via_ferrata" }))).toBe("route");
  });

  it("does not classify leisure=pitch as a gym (issue #480)", () => {
    expect(featureToTypeOSM(feature({ leisure: "pitch" }))).toBeUndefined();
    expect(featureToTypeOSM(feature({ leisure: "pitch", sport: "climbing" }))).toBeUndefined();
    // A real gym tagged as a pitch keeps its gym classification through its climbing tag
    expect(featureToTypeOSM(feature({ leisure: "pitch", sport: "climbing", climbing: "indoor_wall" }))).toBe("gym");
  });

  it("classifies other climbing sport features as areas", () => {
    expect(featureToTypeOSM(feature({ sport: "climbing" }))).toBe("area");
  });

  it("keeps non-climbing features unclassified", () => {
    expect(featureToTypeOSM(feature({ sport: "hiking" }))).toBeUndefined();
  });
});

describe("climbing grades", () => {
  it.each([
    ["climbing:grade:saxon", "VIIb", "Saxon"],
    ["climbing:grade:norwegian", "6+", "Scandinavian"],
    ["climbing:grade:british_adjectival", "E2", "UKAdj"],
    ["climbing:grade:british_technical", "6a", "UKTech"],
    ["climbing:grade:ewbank", "25", "Ewbank"],
    ["climbing:grade:polish", "VI.2", "Polish"],
    ["climbing:grade:ice", "WI4", "WI"],
    ["climbing:grade:mixed", "M7", "Mixed"],
    ["climbing:grade:dry", "D6", "DryTooling"],
    ["climbing:grade:aid", "A2", "Aid"],
  ])("maps %s to its grading scale", (key, value, scale) => {
    expect(getGrade({ [key]: value })).toMatchObject({ v: { scale } });
  });

  it.each([
    ["Saxon", "climbing:grade:saxon"],
    ["Scandinavian", "climbing:grade:norwegian"],
    ["Ewbank", "climbing:grade:ewbank"],
    ["Polish", "climbing:grade:polish"],
    ["SAC", "sac_scale"],
  ] as const)("maps scale %s to %s", (scale, key) => {
    expect(scaleIdToTag(scale)).toBe(key);
  });

  it("reads OSM's +/- via_ferrata_scale suffixes (issue #395)", () => {
    // The raw value is kept, like the plain numeric forms, but it now resolves to a Hüsler rank
    expect(getGrade({ via_ferrata_scale: "3+" })).toMatchObject({ v: { scale: "Huesler", v: "3+" } });
    expect(getGrade({ via_ferrata_scale: "2-" })).toMatchObject({ v: { scale: "Huesler", v: "2-" } });
    expect(getGradeReference({ via_ferrata_scale: "3+" })).toBe(34);
    expect(getGradeReference({ via_ferrata_scale: "2-" })).toBe(18);
  });
});

describe("partly aided routes (issue #387)", () => {
  const partlyAided = {
    climbing: "route",
    "climbing:grade:french:min": "7b",
    "climbing:grade:aid": "A0",
  };

  it("uses the grade-when-aided min grade as the route's grade, not the aid level", () => {
    expect(getGrade(partlyAided)).toEqual({
      v: { v: "7b", scale: "French" },
      source: "climbing:grade:french:min",
    });
  });

  it("keeps the free grade ahead of the min grade when both exist", () => {
    expect(getGrade({ ...partlyAided, "climbing:grade:french": "8a" })).toEqual({
      v: { v: "8a", scale: "French" },
      source: "climbing:grade:french",
    });
  });

  it("falls back to the min grade when the route only has climbing:aid=yes", () => {
    expect(getGrade({ climbing: "route_bottom", "climbing:aid": "yes", "climbing:grade:french:min": "6c" })).toEqual({
      v: { v: "6c", scale: "French" },
      source: "climbing:grade:french:min",
    });
  });

  it("returns the aid level when no min grade exists", () => {
    expect(getGrade({ climbing: "route", "climbing:grade:aid": "A2" })).toEqual({
      v: { v: "A2", scale: "Aid" },
      source: "climbing:grade:aid",
    });
  });

  it("does not read range min tags on areas as aided grades", () => {
    expect(
      getGrade({
        climbing: "area",
        "climbing:aid": "yes",
        "climbing:grade:french:min": "6a",
        "climbing:grade:french:max": "8a",
      }),
    ).toBeUndefined();
  });
});

describe("sac_scale on via ferratas (issue #234)", () => {
  it("uses sac_scale as the written grade of a via ferrata", () => {
    expect(getGrade({ climbing: "via_ferrata", sac_scale: "T3" })).toEqual({
      v: { v: "T3", scale: "SAC" },
      source: "sac_scale",
    });
    expect(getGrade({ highway: "via_ferrata", sac_scale: "alpine_hiking" })).toMatchObject({
      v: { v: "T4", scale: "SAC" },
      source: "sac_scale",
    });
  });

  it("keeps dedicated via ferrata grades ahead of sac_scale", () => {
    expect(getGrade({ climbing: "via_ferrata", via_ferrata_scale: "K3", sac_scale: "T3" })).toMatchObject({
      v: { scale: "Huesler" },
      source: "via_ferrata_scale",
    });
  });

  it("ignores sac_scale on non-via-ferrata features", () => {
    expect(getGrade({ climbing: "route", sac_scale: "T3" })).toBeUndefined();
  });

  it("recognizes sac_scale as a valid route tag", () => {
    const rule = getTagRule("route", "sac_scale");
    const accepts = (value: string) => (typeof rule === "function" ? rule(value) : false);
    expect(accepts("T3")).toBe(true);
    expect(accepts("t6")).toBe(true);
    expect(accepts("alpine_hiking")).toBe(true);
    expect(accepts("bananas")).toBe(false);
  });

  it("treats sac_scale as a via ferrata grade, not an element type indicator", () => {
    expect(isViaFerrata({ sac_scale: "T2" })).toBe(false);
    expect(isViaFerrata({ highway: "via_ferrata" })).toBe(true);
  });
});

describe("climbing styles", () => {
  it("returns enabled styles and route counts while ignoring no values", () => {
    expect(
      getClimbingStyles({
        "climbing:sport": "yes",
        "climbing:trad": "2",
        "climbing:ice": "no",
        "climbing:mixed": "yes",
      }),
    ).toEqual([
      { key: "sport", label: "Sport", count: undefined },
      { key: "trad", label: "Trad", count: 2 },
      { key: "mixed", label: "Mixed ice", count: undefined },
    ]);
  });
});

describe("climbing lengths", () => {
  it("converts an unsupported feet value to meters for display", () => {
    expect(parseClimbingLength("100'")).toEqual({ meters: 30.48, sourceUnit: "feet" });
    expect(getLength({ "climbing:length": "100'" })).toBe(30.48);
  });

  it("accepts meter values and common feet spellings", () => {
    expect(parseClimbingLength("12.5 m")).toEqual({ meters: 12.5, sourceUnit: "meters" });
    expect(parseClimbingLength("100 ft")).toEqual({ meters: 30.48, sourceUnit: "feet" });
    expect(parseClimbingLength("unknown")).toBeUndefined();
  });
});

describe("gym phone numbers", () => {
  it("prefers phone and falls back to contact:phone", () => {
    expect(getPhone({ phone: "+1 555 0100", "contact:phone": "+1 555 0200" })).toBe("+1 555 0100");
    expect(getPhone({ "contact:phone": "+1 555 0200" })).toBe("+1 555 0200");
  });

  it("reads the email from email or contact:email (issue #249)", () => {
    expect(getEmail({ email: "gym@example.com" })).toBe("gym@example.com");
    expect(getEmail({ "contact:email": "gym@example.com" })).toBe("gym@example.com");
    expect(getEmail({})).toBeUndefined();
  });
});

describe("isProjectRoute", () => {
  it("detects routes with 'project' or variations in name or description (issue #452)", () => {
    expect(isProjectRoute({ name: "Project" })).toBe(true);
    expect(isProjectRoute({ name: "The Big Project" })).toBe(true);
    expect(isProjectRoute({ name: "Open Projet" })).toBe(true);
    expect(isProjectRoute({ name: "Projekt 1" })).toBe(true);
    expect(isProjectRoute({ name: "Progetto 5" })).toBe(true);
    expect(isProjectRoute({ description: "Still a project" })).toBe(true);
    expect(isProjectRoute({ name: "Route 12", description: "Projet ouvert" })).toBe(true);
  });

  it("returns false for regular names or undefined", () => {
    expect(isProjectRoute(undefined)).toBe(false);
    expect(isProjectRoute({ name: "Action Directe" })).toBe(false);
    expect(isProjectRoute({ name: "Projection" })).toBe(false);
    expect(isProjectRoute({ description: "Projection of the ridge" })).toBe(false);
  });
});

describe("deprecated tags in processedTags / getTagRule", () => {
  it("marks ele and ele:* tags as deprecated with guidance on routes and areas", () => {
    const routeEle = getTagRule("route", "ele");
    expect(routeEle).toEqual({
      deprecated: expect.stringContaining("climbing:length"),
    });
    expect(getTagRule("route", "ele:ft")).toEqual(routeEle);

    const areaEle = getTagRule("area", "ele");
    expect(areaEle).toEqual({
      deprecated: expect.stringContaining("discouraged"),
    });
    expect(getTagRule("gym", "ele:source")).toEqual(areaEle);
  });

  it("keeps regular validators and unknown tags unaffected", () => {
    expect(typeof getTagRule("route", "name")).toBe("function");
    expect(typeof getTagRule("route", "description:fr")).toBe("function");
    expect(typeof getTagRule("gym", "opening_hours")).toBe("function");
    expect(typeof getTagRule("route", "climbing:length")).toBe("function");
    expect(getTagRule("route", "element" as any)).toBeUndefined();
    expect(getTagRule(undefined, "ele")).toBeUndefined();
  });

  it("marks recognized climbing tags as known on every feature type", () => {
    for (const featureType of ["route", "area", "gym"] as const) {
      expect(typeof getTagRule(featureType, "climbing:multipitch")).toBe("function");
      expect(typeof getTagRule(featureType, "climbing:rock")).toBe("function");
      expect(typeof getTagRule(featureType, "access")).toBe("function");
      expect(typeof getTagRule(featureType, "wikimedia_commons")).toBe("function");
      expect(typeof getTagRule(featureType, "image")).toBe("function");
    }
    // yes/no tags only accept those values
    expect(callRule(getTagRule("area", "climbing:summit_log"), "yes")).toBe(true);
    expect(callRule(getTagRule("area", "climbing:summit_log"), "sometimes")).toBe(false);
    expect(callRule(getTagRule("area", "site"), "climbing")).toBe(true);
    expect(callRule(getTagRule("area", "site"), "hiking")).toBe(false);
    // numeric tags only accept numbers
    expect(callRule(getTagRule("route", "climbing:bolts"), "12")).toBe(true);
    expect(callRule(getTagRule("route", "climbing:bolts"), "many")).toBe(false);
    // climbing:bolt carries a bolt count or "anchor" on the anchor points (issue #607)
    expect(callRule(getTagRule("route", "climbing:bolt"), "12")).toBe(true);
    expect(callRule(getTagRule("route", "climbing:bolt"), "anchor")).toBe(true);
    expect(callRule(getTagRule("route", "climbing:bolt"), "bolts")).toBe(false);
    // grade ranges carry plain grades of the same scale
    expect(callRule(getTagRule("route", "climbing:grade:french:min"), "6a")).toBe(true);
  });

  it("recognizes numbered image tag families (issue #710)", () => {
    for (const featureType of ["route", "area", "gym"] as const) {
      expect(typeof getTagRule(featureType, "wikimedia_commons:2")).toBe("function");
      expect(typeof getTagRule(featureType, "image:3")).toBe("function");
      expect(typeof getTagRule(featureType, "wikimedia_commons:2:path")).toBe("function");
    }
    expect(getTagRule("route", "wikimedia_commons:x" as any)).toBeUndefined();
  });

  it("marks recognized tag prefix families as known", () => {
    expect(typeof getTagRule("area", "name:en")).toBe("function");
    expect(typeof getTagRule("area", "name:oc")).toBe("function");
    expect(typeof getTagRule("route", "climbing:url:thecrag")).toBe("function");
    expect(typeof getTagRule("area", "climbing:hazard:loose_rock")).toBe("function");
    expect(callRule(getTagRule("area", "climbing:hazard:loose_rock"), "no")).toBe(true);
    expect(typeof getTagRule("route", "climbing:inclination:slab")).toBe("function");
    expect(callRule(getTagRule("area", "website:x"), "https://x.com/crag")).toBe(true);
    expect(callRule(getTagRule("area", "website:x"), "not a url")).toBe(false);
  });

  it("recognizes every climbing value used to type features", () => {
    for (const value of routeClimbingValues) {
      expect(callRule(getTagRule("route", "climbing"), value)).toBe(true);
    }
    for (const value of areaClimbingValues) {
      expect(callRule(getTagRule("area", "climbing"), value)).toBe(true);
    }
  });

  it("offers grading scales matching the climbing style", () => {
    expect(getRelatedGradeScales({ "climbing:boulder": "yes" }).map((s) => s.id)).toEqual(["FB", "Hueco"]);
    expect(getRelatedGradeScales({ "climbing:ice": "yes" }).map((s) => s.id)).toEqual(["WI", "Mixed", "DryTooling"]);
    expect(getRelatedGradeScales({ "climbing:aid": "yes" }).map((s) => s.id)).toEqual(["Aid", "CleanAid"]);
    expect(getRelatedGradeScales({ "climbing:sport": "yes" }).map((s) => s.id)).toContain("French");
    expect(getRelatedGradeScales({ "climbing:sport": "yes" }).map((s) => s.id)).not.toContain("FB");
  });
});

describe("diagnostic whitelists", () => {
  it("accepts sport=via_ferrata, the legacy via ferrata tagging (issue #252)", () => {
    expect(callRule(getTagRule("route", "sport"), "via_ferrata")).toBe(true);
    expect(callRule(getTagRule("area", "sport"), "via_ferrata")).toBe(true);
    expect(featureToTypeOSM(feature({ sport: "via_ferrata" }))).toBe("route");
    expect(isViaFerrata({ sport: "via_ferrata" })).toBe(true);
  });

  it("accepts route=via_ferrata relations with type=route", () => {
    const tags = { type: "route", route: "via_ferrata" };
    expect(callRule(getTagRule("route", "type"), "route")).toBe(true);
    expect(callRule(getTagRule("route", "route"), "via_ferrata")).toBe(true);
    expect(featureToTypeOSM(feature(tags))).toBe("route");
    expect(isViaFerrata(tags)).toBe(true);
  });

  it("accepts fee=donation (issue #250)", () => {
    expect(callRule(getTagRule("area", "fee"), "donation")).toBe(true);
    expect(callRule(getTagRule("area", "fee"), "maybe")).toBe(false);
  });

  it("accepts leisure=pitch on gyms (issue #248), but pitch alone is not a gym (issue #480)", () => {
    expect(callRule(getTagRule("gym", "leisure"), "pitch")).toBe(true);
    expect(featureToTypeOSM(feature({ leisure: "pitch" }))).toBeUndefined();
  });
});
