import { describe, expect, it } from "vitest";
import type { OsmFeature } from "osm-api";
import type { OsmNode, OsmWay } from "osm-api";
import type { DataJSON } from "@bloknote/common";
import type { DataTree } from "#lib/types.js";
import {
  collectSubtreeDiagnostics,
  diagnosticFixesForPlace,
  getFeatureDiagnostics,
  getSubtreeDiagnosticStatus,
  type WayDiagnosticsContext,
} from "./diagnostics.js";

/** Builds a live OSM API way context for the tests: the API metadata fields are not needed */
const wayContext = (
  routeWaysByNode: [number, Record<string, unknown>[]][] = [],
  nodesByWay: [number, Record<string, unknown>[]][] = [],
): WayDiagnosticsContext => ({
  routeWaysByNodeId: new Map(routeWaysByNode.map(([id, ways]) => [id, ways as unknown as OsmWay[]])),
  nodesByWayId: new Map(nodesByWay.map(([id, nodes]) => [id, nodes as unknown as OsmNode[]])),
});

function route(tags: Record<string, string>): OsmFeature {
  return { type: "node", id: 1, lat: 0, lon: 0, tags } as OsmFeature;
}

describe("getFeatureDiagnostics", () => {
  it("reports clean routes with no diagnostics", () => {
    const diags = getFeatureDiagnostics(
      route({
        sport: "climbing",
        climbing: "route_bottom",
        "climbing:sport": "yes",
        name: "Action Directe",
        "climbing:grade:uiaa": "XI",
      }),
    );
    expect(diags).toEqual([]);
  });

  it("offers a resolver for a missing name", () => {
    const missingName = getFeatureDiagnostics(
      route({
        sport: "climbing",
        climbing: "route_bottom",
        "climbing:grade:french": "6a",
        "climbing:sport": "yes",
      }),
    ).find((diagnostic) => diagnostic.id === "missing:name");

    expect(missingName?.resolver).toBe("name");
  });

  it("offers a one-click style fix inferred from a grade that determines the style (issue #413)", () => {
    const diagnostic = getFeatureDiagnostics(
      route({ sport: "climbing", climbing: "route_bottom", "climbing:grade": "V5" }),
    ).find((d) => d.id === "missing:climbing-style");

    expect(diagnostic?.fixes).toEqual([
      { label: "Set climbing:boulder=yes (from the Hueco grade)", patch: { set: { "climbing:boulder": "yes" } } },
    ]);
    // The full style picker stays available next to the one-click fix
    expect(diagnostic?.resolver).toBe("climbing-style");
  });

  it("does not guess the style of a route-family grade (issue #413)", () => {
    const diagnostic = getFeatureDiagnostics(
      route({ sport: "climbing", climbing: "route_bottom", "climbing:grade:french": "6a" }),
    ).find((d) => d.id === "missing:climbing-style");

    expect(diagnostic?.fixes).toBeUndefined();
    expect(diagnostic?.resolver).toBe("climbing-style");
  });

  it("does not require route metadata on way endpoints", () => {
    const diagnostics = getFeatureDiagnostics(
      route({ climbing: "route_bottom" }),
      undefined,
      route({ climbing: "route" }),
    );

    expect(diagnostics.map((diagnostic) => diagnostic.id)).not.toContain("missing:name");
    expect(diagnostics.map((diagnostic) => diagnostic.id)).not.toContain("missing:grade");
    expect(diagnostics.map((diagnostic) => diagnostic.id)).not.toContain("missing:climbing-style");
  });

  it("flags deprecated ele tag on routes and suggests moving to climbing:length", () => {
    const diags = getFeatureDiagnostics(
      route({
        sport: "climbing",
        climbing: "route_bottom",
        name: "Tall Route",
        "climbing:grade:french": "6a",
        ele: "25 m",
      }),
    );
    const eleDiag = diags.find((d) => d.id === "deprecated:ele");
    expect(eleDiag).toBeDefined();
    expect(eleDiag!.fixes?.map((f) => f.patch)).toContainEqual({
      set: { "climbing:length": "25" },
      remove: ["ele"],
    });
    expect(eleDiag!.fixes?.map((f) => f.patch)).toContainEqual({ remove: ["ele"] });
  });

  it("flags multiple conflicting grade tags while allowing UK adjectival+technical pairs", () => {
    const conflict = getFeatureDiagnostics(
      route({
        sport: "climbing",
        climbing: "route_bottom",
        name: "Dual",
        "climbing:grade:french": "6a",
        "climbing:grade:yds": "5.10a",
      }),
    );
    const duplicate = conflict.find((d) => d.id === "duplicate:grades");
    expect(duplicate).toBeDefined();
    expect(diagnosticFixesForPlace(duplicate!, "europe/france/crag")).toHaveLength(1);
    expect(diagnosticFixesForPlace(duplicate!, "americas/north/crag")).toHaveLength(1);
    expect(
      diagnosticFixesForPlace(
        getFeatureDiagnostics(
          route({
            sport: "climbing",
            climbing: "route_bottom",
            name: "Dual",
            "climbing:grade:uiaa": "9",
            "climbing:grade:polish": "VI.4",
          }),
        ).find((d) => d.id === "duplicate:grades")!,
        "americas/north/crag",
      ),
    ).toHaveLength(2);

    const ukTrad = getFeatureDiagnostics(
      route({
        sport: "climbing",
        climbing: "route_bottom",
        name: "UK Trad",
        "climbing:grade:british_adjectival": "E1",
        "climbing:grade:british_technical": "5b",
      }),
    );
    expect(ukTrad.some((d) => d.id === "duplicate:grades")).toBe(false);
  });

  it("allows grades from different climbing families on the same route", () => {
    const diags = getFeatureDiagnostics(
      route({
        sport: "climbing",
        climbing: "route_bottom",
        "climbing:sport": "yes",
        "climbing:aid": "yes",
        name: "Mixed climbing types",
        "climbing:grade:french": "6b",
        "climbing:grade:aid": "A2",
        "climbing:grade:fb": "6B",
      }),
    );
    expect(diags.some((d) => d.id === "duplicate:grades")).toBe(false);
  });

  it("flags grades of different disciplines and offers a split fix (issue #477)", () => {
    const parent = { type: "relation", id: 2 } as OsmFeature;
    const diags = getFeatureDiagnostics(
      route({
        sport: "climbing",
        climbing: "route_bottom",
        "climbing:sport": "yes",
        name: "Dual",
        "climbing:grade:french": "6a",
        "climbing:grade:ice": "4",
      }),
      undefined,
      parent,
    );
    const mixed = diags.find((d) => d.id === "duplicate:disciplines");
    expect(mixed).toBeDefined();
    // One "keep" fix per discipline, plus a split fix for the grade that determines a style
    expect(mixed!.fixes?.filter((f) => !f.patch.splitRoute)).toHaveLength(2);
    const split = mixed!.fixes?.find((f) => f.patch.splitRoute);
    expect(split?.patch.splitRoute).toEqual({
      gradeKey: "climbing:grade:ice",
      styleKey: "climbing:ice",
    });
    // Way routes cannot be duplicated as a node: no split fix there
    const wayRoute = { ...route({ "climbing:grade:french": "6a", "climbing:grade:ice": "4" }), type: "way" } as OsmFeature;
    const wayDiags = getFeatureDiagnostics(wayRoute, undefined, parent);
    expect(wayDiags.find((d) => d.id === "duplicate:disciplines")?.fixes?.some((f) => f.patch.splitRoute)).toBe(false);
  });

  it("does not offer a split for an aid rating on a free route (issue #477)", () => {
    const parent = { type: "relation", id: 2 } as OsmFeature;
    const diags = getFeatureDiagnostics(
      route({
        sport: "climbing",
        climbing: "route_bottom",
        "climbing:sport": "yes",
        "climbing:aid": "yes",
        name: "Aided free climb",
        "climbing:grade:french": "6b",
        "climbing:grade:aid": "A2",
      }),
      undefined,
      parent,
    );
    const mixed = diags.find((d) => d.id === "duplicate:disciplines");
    expect(mixed).toBeDefined();
    // The free and aid grades of the same line are valid: only "keep one" fixes are offered, the
    // dropped grade should then be mentioned in the description
    expect(mixed!.fixes?.some((f) => f.patch.splitRoute)).toBe(false);
    expect(mixed!.fixes).toHaveLength(2);
  });

  it("does not treat SAC hiking difficulty as a second via ferrata grade", () => {
    const diags = getFeatureDiagnostics(
      route({
        highway: "via_ferrata",
        name: "Difficult alpine ferrata",
        via_ferrata_scale: "K3",
        sac_scale: "difficult_alpine_hiking",
      }),
    );
    expect(diags.some((d) => d.id === "duplicate:grades" || d.id === "invalid:sac_scale")).toBe(false);
  });

  it("flags routes with an unknown climbing style", () => {
    const diags = getFeatureDiagnostics(
      route({
        sport: "climbing",
        climbing: "route_bottom",
        name: "Mystery",
        "climbing:grade:french": "6a",
      }),
    );
    expect(diags.find((d) => d.id === "missing:climbing-style")?.resolver).toBe("climbing-style");
    expect(
      getFeatureDiagnostics(
        route({
          sport: "climbing",
          climbing: "route_bottom",
          name: "Sport Route",
          "climbing:sport": "yes",
          "climbing:grade:french": "6a",
        }),
      ).some((d) => d.id === "missing:climbing-style"),
    ).toBe(false);
  });

  it("flags project routes that have a grade set", () => {
    const diags = getFeatureDiagnostics(
      route({
        sport: "climbing",
        climbing: "route_bottom",
        name: "Open Project",
        "climbing:grade:french": "8a",
      }),
    );
    const projectDiag = diags.find((d) => d.id === "conflict:project-grade");
    expect(projectDiag).toBeDefined();
    expect(projectDiag!.fixes?.[0]?.patch).toEqual({ remove: ["climbing:grade:french"] });
  });

  it("flags missing sport=climbing, missing name, missing grade, and invalid values", () => {
    const diags = getFeatureDiagnostics(route({ climbing: "route_bottom", "climbing:length": "not-a-number" }));
    expect(diags.map((d) => d.id)).toEqual(
      expect.arrayContaining(["invalid:climbing:length", "missing:sport", "missing:name", "missing:grade"]),
    );
    expect(diags.find((d) => d.id === "missing:grade")?.resolver).toBe("grade");
  });

  it("offers to set height to the bare number of meters (issue #557)", () => {
    const diags = getFeatureDiagnostics(route({ climbing: "route_bottom", height: "30 m" }));
    const diag = diags.find((d) => d.id === "invalid:height");
    expect(diag).toBeDefined();
    // All the fixing options are presented (issue #559): normalizing, or dropping the tag
    expect(diag!.fixes).toEqual([
      { label: "Set height to 30", patch: { set: { height: "30" } } },
      { label: "Remove height", patch: { remove: ["height"] } },
    ]);
  });

  it("offers to remove an invalid tag that has no normalization fix (issue #559)", () => {
    const diags = getFeatureDiagnostics(route({ climbing: "route_bottom", "climbing:length": "not-a-number" }));
    const diag = diags.find((d) => d.id === "invalid:climbing:length");
    expect(diag!.fixes).toEqual([{ label: "Remove climbing:length", patch: { remove: ["climbing:length"] } }]);
  });

  it("offers to drop the generic climbing:grade when no scale matches (issue #559)", () => {
    const diags = getFeatureDiagnostics(
      route({ sport: "climbing", climbing: "route_bottom", name: "X", "climbing:grade": "????" }),
    );
    const diag = diags.find((d) => d.id === "generic:climbing:grade");
    expect(diag!.fixes).toEqual([{ label: "Remove climbing:grade", patch: { remove: ["climbing:grade"] } }]);
  });

  it("flags climbing=crag containing sub-areas and suggests changing to climbing=area", () => {
    const crag = {
      type: "relation",
      id: 10,
      members: [],
      tags: { sport: "climbing", climbing: "crag", name: "Big" },
    } as unknown as OsmFeature;
    const subArea = {
      type: "node",
      id: 11,
      lat: 0,
      lon: 0,
      tags: { sport: "climbing", climbing: "crag", name: "Sub" },
    } as unknown as OsmFeature;
    const diags = getFeatureDiagnostics(crag, [subArea]);
    const diag = diags.find((d) => d.id === "crag:has-subareas");
    expect(diag).toBeDefined();
    expect(diag!.fixes?.[0]?.patch).toEqual({ set: { climbing: "area" } });
  });

  it("flags a child route graded below the grade min of its sector (issue #467)", () => {
    const sector = {
      type: "relation",
      id: 10,
      members: [],
      tags: { sport: "climbing", climbing: "area", name: "Sector", "climbing:grade:french:min": "6a" },
    } as unknown as OsmFeature;
    const easyRoute = route({ sport: "climbing", climbing: "route_bottom", name: "Warmup", "climbing:grade:french": "5c" });
    const inRange = route({ sport: "climbing", climbing: "route_bottom", name: "Normal", "climbing:grade:french": "6b" });
    const diags = getFeatureDiagnostics(sector, [easyRoute, inRange]);
    const diag = diags.find((d) => d.id === "grade-range:climbing:grade:french:min:node-1");
    expect(diag).toBeDefined();
    expect(diag!.severity).toBe("warning");
    expect(diag!.title).toContain("Warmup");
    expect(diag!.fixes?.[0]?.patch).toEqual({ remove: ["climbing:grade:french:min"] });
    // All the fixing options are presented (issue #559): the range can also be widened to include
    // the child grade, since it is in the very scale of the range tag
    expect(diag!.fixes?.[1]).toEqual({
      label: "Set climbing:grade:french:min to 5c",
      patch: { set: { "climbing:grade:french:min": "5c" } },
    });
  });

  it("flags a child route graded above the grade max of its sector, in any scale (issue #467)", () => {
    const sector = {
      type: "relation",
      id: 10,
      members: [],
      tags: { sport: "climbing", climbing: "area", name: "Sector", "climbing:grade:french:max": "7a" },
    } as unknown as OsmFeature;
    // The child grade is in another scale: the comparison goes through the reference rankings
    const hardRoute = route({ sport: "climbing", climbing: "route_bottom", name: "Hard", "climbing:grade:yds": "5.13a" });
    const diags = getFeatureDiagnostics(sector, [hardRoute]);
    const diag = diags.find((d) => d.id.startsWith("grade-range:climbing:grade:french:max:"));
    expect(diag).toBeDefined();
    // The fix removes the range tag instead of replacing its value (issue #554); no widening fix
    // is offered: the child grade is in another scale (issue #559)
    expect(diag!.fixes?.[0]?.label).toBe("Remove climbing:grade:french:max");
    expect(diag!.fixes).toHaveLength(1);
  });

  it("does not count projects as outside the grade range (issue #558)", () => {
    const sector = {
      type: "relation",
      id: 10,
      members: [],
      tags: { sport: "climbing", climbing: "area", name: "Sector", "climbing:grade:french:max": "7a" },
    } as unknown as OsmFeature;
    // A project carries a provisional grade: it is flagged by conflict:project-grade on the route
    // itself, not as out of its sector's range
    const project = route({
      sport: "climbing",
      climbing: "route_bottom",
      name: "The Project",
      "climbing:grade:french": "9a",
    });
    expect(getFeatureDiagnostics(sector, [project]).filter((d) => d.id.startsWith("grade-range:"))).toEqual([]);
  });

  it("does not mix boulder and route grades in the range check (issue #555)", () => {
    const sector = {
      type: "relation",
      id: 10,
      members: [],
      tags: {
        sport: "climbing",
        climbing: "area",
        name: "Sector",
        "climbing:grade:french:min": "6a",
        "climbing:grade:french:max": "7a",
      },
    } as unknown as OsmFeature;
    // A boulder grade of the child says nothing about the route range of the sector
    const boulder = route({ sport: "climbing", climbing: "route_bottom", name: "Bloc", "climbing:grade:fb": "7A" });
    expect(getFeatureDiagnostics(sector, [boulder]).filter((d) => d.id.startsWith("grade-range:"))).toEqual([]);
  });

  it("does not flag routes inside the grade range (issue #467)", () => {
    const sector = {
      type: "relation",
      id: 10,
      members: [],
      tags: {
        sport: "climbing",
        climbing: "area",
        name: "Sector",
        "climbing:grade:french:min": "5a",
        "climbing:grade:french:max": "8a",
      },
    } as unknown as OsmFeature;
    const routes = [
      route({ sport: "climbing", climbing: "route_bottom", name: "A", "climbing:grade:french": "5a" }),
      route({ sport: "climbing", climbing: "route_bottom", name: "B", "climbing:grade:french": "8a" }),
    ];
    expect(getFeatureDiagnostics(sector, routes).filter((d) => d.id.startsWith("grade-range:"))).toEqual([]);
  });

  it("flags routes referencing both a bottom and a top point in the same parent (issue #135)", () => {
    const crag = {
      type: "relation",
      id: 10,
      members: [],
      tags: { sport: "climbing", climbing: "area", name: "Crag" },
    } as unknown as OsmFeature;
    const bottom = {
      type: "node",
      id: 11,
      lat: 0,
      lon: 0,
      tags: { sport: "climbing", climbing: "route_bottom", name: "Transit" },
    } as unknown as OsmFeature;
    const top = {
      type: "node",
      id: 12,
      lat: 1,
      lon: 1,
      tags: { sport: "climbing", climbing: "route_top", name: "Transit" },
    } as unknown as OsmFeature;

    const both = getFeatureDiagnostics(crag, [bottom, top]);
    const diag = both.find((d) => d.id === "duplicate:route-parts:transit");
    expect(diag).toBeDefined();
    expect(diag!.severity).toBe("warning");

    // Only the bottom is referenced: no diagnostic
    expect(getFeatureDiagnostics(crag, [bottom]).some((d) => d.id.startsWith("duplicate:route-parts"))).toBe(false);
  });

  it("explains why climbing:multipitch=1 is wrong and offers to remove it (issue #605)", () => {
    const diagnostic = getFeatureDiagnostics(
      route({ sport: "climbing", climbing: "route_bottom", "climbing:multipitch": "1" }),
    ).find((d) => d.id === "invalid:climbing:multipitch-numeric");

    expect(diagnostic?.severity).toBe("error");
    expect(diagnostic?.fixes).toEqual([
      { label: "Remove climbing:multipitch", patch: { remove: ["climbing:multipitch"] } },
    ]);
  });

  it("offers the proper form of legacy sport=ice_climbing (issue #604)", () => {
    const diagnostic = getFeatureDiagnostics(
      route({ sport: "ice_climbing", climbing: "route_bottom", "climbing:grade:ice": "WI4" }),
    ).find((d) => d.id === "invalid:sport");

    expect(diagnostic?.fixes).toContainEqual({
      label: "Set sport=climbing and climbing:ice=yes",
      patch: { set: { sport: "climbing", "climbing:ice": "yes" } },
    });
    // The generic missing-sport warning would only drop the ice information
    expect(getFeatureDiagnostics(route({ sport: "ice_climbing", climbing: "route_bottom" })).map((d) => d.id)).not.toContain(
      "missing:sport",
    );
  });

  it("flags climbing:bolts=yes as redundant on sport routes (issue #605)", () => {
    const diagnostic = getFeatureDiagnostics(
      route({
        sport: "climbing",
        climbing: "route_bottom",
        "climbing:sport": "yes",
        "climbing:bolts": "yes",
      }),
    ).find((d) => d.id === "redundant:climbing:bolts");

    expect(diagnostic?.severity).toBe("warning");
    expect(diagnostic?.fixes).toEqual([{ label: "Remove climbing:bolts", patch: { remove: ["climbing:bolts"] } }]);
  });

  it("flags route count tags on areas and offers to create the routes (issue #605)", () => {
    const area = { type: "relation", id: 2, tags: { climbing: "area", "climbing:sport": "4", "climbing:multipitch": "2" } };
    const diagnostic = getFeatureDiagnostics(area as unknown as OsmFeature, [], undefined).find(
      (d) => d.id === "area:summary-tags",
    );

    expect(diagnostic?.severity).toBe("warning");
    expect(diagnostic?.fixes).toContainEqual({
      label: "Create 4 Sport routes",
      patch: { createRoutes: { count: 4, set: { "climbing:sport": "yes" } } },
    });
    expect(diagnostic?.fixes).toContainEqual({
      label: "Remove climbing:sport",
      patch: { remove: ["climbing:sport"] },
    });
  });

  it("flags useless default-valued tags such as deepwater=no (issue #233)", () => {
    const diags = getFeatureDiagnostics(
      route({
        sport: "climbing",
        climbing: "route_bottom",
        name: "DWS",
        "climbing:grade:french": "6a",
        deepwater: "no",
      }),
    );
    const diag = diags.find((d) => d.id === "useless:deepwater");
    expect(diag).toBeDefined();
    expect(diag!.severity).toBe("warning");
    expect(diag!.fixes?.[0]?.patch).toEqual({ remove: ["deepwater"] });

    // Any other value is meaningful: no diagnostic
    expect(
      getFeatureDiagnostics(route({ sport: "climbing", climbing: "route_bottom", deepwater: "yes" })).some(
        (d) => d.id === "useless:deepwater",
      ),
    ).toBe(false);
  });

  it("does not flag missing sport=climbing on highway=via_ferrata (issue #251)", () => {
    const diags = getFeatureDiagnostics(
      route({ highway: "via_ferrata", name: "Via Ferrata", sac_scale: "alpine_hiking" }),
    );
    expect(diags.some((d) => d.id === "missing:sport")).toBe(false);
  });

  it("accepts via_ferrata_scale values with a +/- suffix (issue #395)", () => {
    const diags = getFeatureDiagnostics(
      route({ highway: "via_ferrata", name: "Ferrata", via_ferrata_scale: "3+" }),
    );
    expect(diags.some((d) => d.id.startsWith("invalid:"))).toBe(false);
    expect(diags.some((d) => d.id === "nonstandard:via_ferrata_scale")).toBe(false);
  });

  it("offers a fix for non-canonical via_ferrata_scale spellings (issue #397)", () => {
    for (const [value, expected] of [
      ["K3", "3"],
      ["2-3", "2+/3"],
      ["K3+/K4", "3+/4"],
    ] as const) {
      const diags = getFeatureDiagnostics(
        route({ highway: "via_ferrata", name: "Ferrata", via_ferrata_scale: value }),
      );
      const diag = diags.find((d) => d.id === "nonstandard:via_ferrata_scale");
      expect(diag?.fixes?.[0]?.patch.set).toEqual({ via_ferrata_scale: expected });
    }
  });

  it("still flags missing sport=climbing on regular routes", () => {
    const diags = getFeatureDiagnostics(route({ climbing: "route_bottom", name: "Route" }));
    expect(diags.some((d) => d.id === "missing:sport")).toBe(true);
  });

  it("does not flag a missing name on children playground=climbingwall (issue #258)", () => {
    const diags = getFeatureDiagnostics(route({ sport: "climbing", playground: "climbingwall" }));
    expect(diags.some((d) => d.id === "missing:name")).toBe(false);

    // Named walls, and other unnamed features, still get the warning
    expect(getFeatureDiagnostics(route({ sport: "climbing", playground: "climbingwall", name: "Wall" })).length).toBe(
      0,
    );
    expect(
      getFeatureDiagnostics(route({ sport: "climbing", climbing: "indoor_wall" })).some((d) => d.id === "missing:name"),
    ).toBe(true);
  });

  it("flags duplicate email tags and suggests keeping one (issue #249)", () => {
    const diags = getFeatureDiagnostics(
      route({
        sport: "climbing",
        climbing: "indoor_wall",
        name: "Gym",
        email: "a@gym.com",
        "contact:email": "b@gym.com",
      }),
    );
    const diag = diags.find((d) => d.id === "duplicate:email");
    expect(diag).toBeDefined();
    expect(diag!.fixes?.map((f) => f.patch)).toContainEqual({ remove: ["contact:email"] });

    // A single email tag is fine
    expect(
      getFeatureDiagnostics(
        route({ sport: "climbing", climbing: "indoor_wall", name: "Gym", email: "a@gym.com" }),
      ).some((d) => d.id === "duplicate:email"),
    ).toBe(false);
  });
});

describe("collectSubtreeDiagnostics", () => {
  const routeFeature = (id: number, name: string): OsmFeature =>
    ({
      type: "node",
      id,
      lat: 0,
      lon: 0,
      tags: { sport: "climbing", climbing: "route_bottom", name },
    }) as unknown as OsmFeature;
  const sectorFeature = (id: number, name: string, members: number[]): OsmFeature =>
    ({
      type: "relation",
      id,
      tags: { sport: "climbing", climbing: "area", name },
      members: members.map((ref) => ({ type: "node" as const, ref, role: "" })),
    }) as unknown as OsmFeature;
  const wayFeature = (id: number, name: string, tags: Record<string, string> = {}): OsmFeature =>
    ({
      type: "way",
      id,
      nodes: [70, 71],
      tags: { sport: "climbing", climbing: "route", name, ...tags },
    }) as unknown as OsmFeature;
  const cragElements = {
    "world/crag": { type: "relation", id: 10, tags: { sport: "climbing", climbing: "area", name: "Crag" } },
    "world/crag/sector": sectorFeature(100, "Sector A", []),
  } as unknown as Record<string, DataJSON>;
  const cragRoot = { feature: { type: "relation", id: 10, tags: { name: "Crag" } } } as unknown as DataTree;
  const emptyWayContext = { routeWaysByNodeId: new Map(), nodesByWayId: new Map() };

  it("flags a route referenced by two sectors and offers keep-only fixes (issue #278)", () => {
    const dbElements = {
      "world/crag": { type: "relation", id: 10, tags: { sport: "climbing", climbing: "area", name: "Crag" } },
      "world/crag/sector-a": sectorFeature(100, "Sector A", [1]),
      "world/crag/sector-b": sectorFeature(200, "Sector B", [1]),
      "world/crag/sector-a/route": routeFeature(1, "Shared Route"),
      "world/crag/sector-b/route": routeFeature(1, "Shared Route"),
    } as unknown as Record<string, DataJSON>;
    const root = { feature: { type: "relation", id: 10, tags: { name: "Crag" } } } as unknown as DataTree;

    const entries = collectSubtreeDiagnostics(root, "world/crag", dbElements, () => undefined);
    const routeA = entries.find((e) => e.slug === "world/crag/sector-a/route");
    const routeB = entries.find((e) => e.slug === "world/crag/sector-b/route");
    expect(routeA?.diagnostics.some((d) => d.id === "duplicate:parents")).toBe(true);
    expect(routeB?.diagnostics.some((d) => d.id === "duplicate:parents")).toBe(true);

    // From the occurrence in sector A, keeping it only in sector B removes it from sector A
    const fixA = routeA!.diagnostics.find((d) => d.id === "duplicate:parents")!.fixes![0]!;
    expect(fixA.label).toBe("Keep only in Sector B");
    expect(fixA.patch).toEqual({ removeFromRelations: ["world/crag/sector-a"] });
    const fixB = routeB!.diagnostics.find((d) => d.id === "duplicate:parents")!.fixes![0]!;
    expect(fixB.label).toBe("Keep only in Sector A");
    expect(fixB.patch).toEqual({ removeFromRelations: ["world/crag/sector-b"] });
  });

  it("does not flag routes that appear in a single sector (issue #278)", () => {
    const dbElements = {
      "world/crag": { type: "relation", id: 10, tags: { sport: "climbing", climbing: "area", name: "Crag" } },
      "world/crag/sector-a": sectorFeature(100, "Sector A", [1]),
      "world/crag/sector-a/route": routeFeature(1, "Solo Route"),
    } as unknown as Record<string, DataJSON>;
    const root = { feature: { type: "relation", id: 10, tags: { name: "Crag" } } } as unknown as DataTree;

    const entries = collectSubtreeDiagnostics(root, "world/crag", dbElements, () => undefined);
    const routeA = entries.find((e) => e.slug === "world/crag/sector-a/route");
    expect(routeA?.diagnostics.some((d) => d.id === "duplicate:parents")).toBe(false);
  });

  it("flags a sector member node that belongs to a route way and offers to reference the way (issue #392)", () => {
    const dbElements = {
      ...cragElements,
      "world/crag/sector/route": routeFeature(1, "Node Route"),
    } as unknown as Record<string, DataJSON>;
    const ctx = wayContext([
      [1, [{ type: "way", id: 555, nodes: [1, 2], tags: { sport: "climbing", climbing: "route", name: "Way Route" } }]],
    ]);

    const entries = collectSubtreeDiagnostics(cragRoot, "world/crag", dbElements, () => undefined);
    expect(entries.find((e) => e.slug === "world/crag/sector/route")?.diagnostics.some((d) => d.id === "way:member-node")).toBe(false);

    const withWays = collectSubtreeDiagnostics(cragRoot, "world/crag", dbElements, () => undefined, ctx);
    const node = withWays.find((e) => e.slug === "world/crag/sector/route");
    const diag = node?.diagnostics.find((d) => d.id === "way:member-node");
    expect(diag).toBeDefined();
    expect(diag!.fixes![0]!.patch).toEqual({
      replaceRelationMemberIn: {
        relationSlug: "world/crag/sector",
        from: { type: "node", id: 1 },
        to: { type: "way", id: 555 },
      },
    });
  });

  it("offers to drop the node member when the route way is already referenced too (issue #392)", () => {
    const dbElements = {
      ...cragElements,
      "world/crag/sector/route": routeFeature(1, "Node Route"),
      "world/crag/sector/way-555": wayFeature(555, "Way Route"),
    } as unknown as Record<string, DataJSON>;
    const sectorWithBoth = {
      type: "relation",
      id: 100,
      tags: { sport: "climbing", climbing: "area", name: "Sector A" },
      members: [
        { type: "node", ref: 1, role: "" },
        { type: "way", ref: 555, role: "" },
      ],
    } as unknown as OsmFeature;
    const elements = { ...dbElements, "world/crag/sector": sectorWithBoth };
    const ctx = wayContext(
      [[1, [{ type: "way", id: 555, nodes: [1, 2], tags: { sport: "climbing", climbing: "route", name: "Way Route" } }]]],
    );

    const entries = collectSubtreeDiagnostics(cragRoot, "world/crag", elements, () => undefined, ctx);
    const diag = entries
      .find((e) => e.slug === "world/crag/sector/route")
      ?.diagnostics.find((d) => d.id === "way:member-node");
    expect(diag).toBeDefined();
    expect(diag!.fixes![0]!.patch).toEqual({ removeFromRelations: ["world/crag/sector"] });
  });

  it("flags a grade set on a node of a route way and offers to move it to the way (issue #392)", () => {
    const dbElements = {
      ...cragElements,
      "world/crag/sector/way-555": wayFeature(555, "Way Route"),
    } as unknown as Record<string, DataJSON>;
    const ctx = wayContext([], [
      [
        555,
        [
          { type: "node", id: 70, lat: 0, lon: 0, tags: { name: "Bottom", "climbing:grade:french": "6a" } },
          { type: "node", id: 71, lat: 0.001, lon: 0, tags: {} },
        ],
      ],
    ]);

    const entries = collectSubtreeDiagnostics(cragRoot, "world/crag", dbElements, () => undefined, ctx);
    const way = entries.find((e) => e.slug === "world/crag/sector/way-555");
    const diag = way?.diagnostics.find((d) => d.id === "way:grade-on-node");
    expect(diag).toBeDefined();
    expect(diag!.fixes![0]!.patch).toEqual({
      set: { "climbing:grade:french": "6a" },
      wayNodeRemove: { id: 70, keys: ["climbing:grade:french"] },
    });

    // Without the live way data (offline), no grade-on-node diagnostic
    const offline = collectSubtreeDiagnostics(cragRoot, "world/crag", dbElements, () => undefined, emptyWayContext);
    expect(offline.find((e) => e.slug === "world/crag/sector/way-555")?.diagnostics.some((d) => d.id === "way:grade-on-node")).toBe(false);
  });

  it("does not flag multipitch ways or ways that already carry a grade (issue #392)", () => {
    const ctx = wayContext([], [[555, [{ type: "node", id: 70, lat: 0, lon: 0, tags: { "climbing:grade:french": "6a" } }]]]);
    const hasGradeOnNode = (wayTags: Record<string, string>): boolean => {
      const dbElements = {
        ...cragElements,
        "world/crag/sector/way-555": wayFeature(555, "Way Route", wayTags),
      } as unknown as Record<string, DataJSON>;
      const entries = collectSubtreeDiagnostics(cragRoot, "world/crag", dbElements, () => undefined, ctx);
      return entries
        .find((e) => e.slug === "world/crag/sector/way-555")
        ?.diagnostics.some((d) => d.id === "way:grade-on-node") ?? false;
    };

    // A multipitch way keeps the grades on its nodes: every pitch has its own grade
    expect(hasGradeOnNode({ "climbing:multipitch": "yes" })).toBe(false);
    expect(hasGradeOnNode({ "climbing:pitches": "3" })).toBe(false);
    // A way that already carries a grade is fine
    expect(hasGradeOnNode({ "climbing:grade:french": "6b" })).toBe(false);
  });

  it("summarizes subtree diagnostic severity without counts", () => {
    const clean = {
      "world/crag/route": route({
        sport: "climbing",
        climbing: "route_bottom",
        "climbing:sport": "yes",
        name: "Clean",
        "climbing:grade:french": "6a",
      }),
    };
    expect(getSubtreeDiagnosticStatus(clean)).toBe("clean");
    expect(getSubtreeDiagnosticStatus({ ...clean, "world/crag/missing": route({ climbing: "route" }) })).toBe(
      "warning",
    );
    expect(
      getSubtreeDiagnosticStatus({
        ...clean,
        "world/crag/invalid": route({
          sport: "climbing",
          climbing: "route_bottom",
          "climbing:sport": "yes",
          name: "Invalid",
          "climbing:grade:french": "6a",
          "climbing:grade:yds": "5.10a",
        }),
      }),
    ).toBe("error");
  });
});

describe("route tags on a bottom/top point (issue #665)", () => {
  const point = (tags: Record<string, string>): OsmFeature =>
    ({ type: "node", id: 1, lat: 0, lon: 0, tags }) as unknown as OsmFeature;
  const way = (tags: Record<string, string> = {}): OsmFeature =>
    ({
      type: "way",
      id: 10,
      nodes: [1, 2],
      tags: { sport: "climbing", climbing: "route", name: "Geb", ...tags },
    }) as unknown as OsmFeature;

  it("warns when the point carries route-level tags and offers to move them to the way", () => {
    const diags = getFeatureDiagnostics(
      point({ sport: "climbing", climbing: "route_bottom", "climbing:sport": "yes", "climbing:grade:french": "6a" }),
      undefined,
      way(),
    );
    const diag = diags.find((d) => d.id === "route-tags-on-point");
    expect(diag?.severity).toBe("warning");
    // The way carries sport=climbing already: only the grade and the style are moved
    const moves = diag!.fixes!.filter((f) => f.patch.moveToParentWay);
    expect(moves.map((f) => f.patch.moveToParentWay!.set)).toEqual([
      { "climbing:grade:french": "6a" },
      { "climbing:sport": "yes" },
    ]);
    expect(moves.every((f) => f.patch.moveToParentWay!.remove.length === 1)).toBe(true);
    expect(diag!.fixes!.some((f) => f.label.includes("already carries"))).toBe(true);
  });

  it("offers to drop the tags the way already carries", () => {
    const diags = getFeatureDiagnostics(
      point({ climbing: "route_top", "climbing:grade:french": "6a" }),
      undefined,
      way({ "climbing:grade:french": "6a" }),
    );
    const diag = diags.find((d) => d.id === "route-tags-on-point")!;
    expect(diag.fixes).toEqual([
      { label: "Remove climbing:grade:french (the way already carries it)", patch: { remove: ["climbing:grade:french"] } },
    ]);
  });

  it("stays silent on a clean point of the way", () => {
    const diags = getFeatureDiagnostics(point({ climbing: "route_bottom", name: "Geb" }), undefined, way());
    expect(diags.some((d) => d.id === "route-tags-on-point")).toBe(false);
  });

  it("suppresses the misleading missing:* diagnostics of a way member node", () => {
    const dbElements = {
      "world/crag": { type: "relation", id: 10, tags: { sport: "climbing", climbing: "area", name: "Crag" } },
      "world/crag/sector": { type: "relation", id: 100, tags: { sport: "climbing", climbing: "area", name: "Sector" }, members: [{ type: "node", ref: 1, role: "" }] },
      "world/crag/sector/point": point({ climbing: "route_bottom" }),
    } as unknown as Record<string, DataJSON>;
    const root = { feature: { type: "relation", id: 10, tags: { name: "Crag" } } } as unknown as DataTree;

    // Without the live way context the point is still reported as an unstyled route
    const offline = collectSubtreeDiagnostics(root, "world/crag", dbElements, () => undefined);
    const offlinePoint = offline.find((e) => e.slug === "world/crag/sector/point");
    expect(offlinePoint?.diagnostics.some((d) => d.id === "missing:climbing-style")).toBe(true);

    // With the way context the point belongs to a route way: no missing:* noise (issue #665)
    const online = collectSubtreeDiagnostics(root, "world/crag", dbElements, () => undefined, {
      routeWaysByNodeId: new Map([[1, [way() as unknown as OsmWay]]]),
      nodesByWayId: new Map(),
    });
    const onlinePoint = online.find((e) => e.slug === "world/crag/sector/point");
    expect(onlinePoint?.diagnostics.some((d) => d.id.startsWith("missing:"))).toBe(false);
  });
});
