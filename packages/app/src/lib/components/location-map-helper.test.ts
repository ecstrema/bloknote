import { describe, expect, it } from "vitest";
import {
  CLIMBING_LAYERS,
  deepestCommonParent,
  featureToMapElement,
  orderedWayCoordinates,
  partitionMapElements,
} from "./location-map-helper.js";
import { ROUTE_STYLE_COLORS } from "@bloknote/osm-climbing";
import type { OsmFeature } from "osm-api";
import type { MapElementFeature } from "#lib/data/db/types.js";

describe("location-map-helper", () => {
  it("finds the deepest common parent of clustered slugs (issue #615)", () => {
    // All the clustered elements of one sector: the sector itself is the target, not its parent
    expect(
      deepestCommonParent([
        "europe/spain/andalucia/malaga/el-chorro/escaleras/serena/la-trifulca",
        "europe/spain/andalucia/malaga/el-chorro/escaleras/serena/cervecita-fresquita",
        "europe/spain/andalucia/malaga/el-chorro/escaleras/el-rinconcito-yeye/spanish-bomba",
      ]),
    ).toBe("europe/spain/andalucia/malaga/el-chorro/escaleras");
    // Elements spanning two sectors of the same crag meet at the crag
    expect(
      deepestCommonParent([
        "europe/spain/andalucia/malaga/el-chorro/escaleras/serena/la-trifulca",
        "europe/spain/andalucia/malaga/el-chorro/desplomilandia/el-cable/una-ruta",
      ]),
    ).toBe("europe/spain/andalucia/malaga/el-chorro");
    // A single slug is itself (the caller handles this case, but the helper agrees)
    expect(deepestCommonParent(["europe/spain/andalucia/malaga/el-chorro"])).toBe(
      "europe/spain/andalucia/malaga/el-chorro",
    );
  });

  it("converts cliff feature to map element with cliff path styling", () => {
    const cliffNode = {
      type: "node",
      id: 12345,
      lat: 45.0,
      lon: 5.0,
      tags: {
        natural: "cliff",
        name: "Grand Cliff",
      },
    } as unknown as OsmFeature;
    const el = featureToMapElement("world/europe/france/grand-cliff", cliffNode);
    expect(el).toBeDefined();
    expect(el?.properties.elementType).toBe("cliff");
    expect(el?.geometry.type).toBe("LineString");
  });

  it("converts route feature with grade to map element with grade fill and style stroke", () => {
    const routeNode = {
      type: "node",
      id: 67890,
      lat: 45.1,
      lon: 5.1,
      tags: {
        name: "Voie Normale",
        climbing: "route_bottom",
        "climbing:sport": "yes",
        "climbing:grade:french": "6a",
      },
    } as unknown as OsmFeature;
    const el = featureToMapElement("world/europe/france/crag/voie-normale", routeNode);
    expect(el).toBeDefined();
    expect(el?.properties.elementType).toBe("route");
    expect(el?.properties.routeStyle).toBe("sport");
    expect(el?.properties.strokeColor).toBe(ROUTE_STYLE_COLORS.sport);
    expect(el?.properties.grade).toBe("6a");
    expect(el?.properties.fillColor).toContain("hsl(");
  });

  it("treats a way mapped as a route as a route point (issue #280)", () => {
    const wayRoute = {
      type: "way",
      id: 24680,
      center: { lat: 45.2, lon: 5.2 },
      nodes: [1, 2, 3],
      tags: {
        name: "Grande Voie",
        climbing: "route",
        sport: "climbing",
        "climbing:grade:french": "6b",
      },
    } as unknown as OsmFeature;
    const el = featureToMapElement("world/europe/france/crag/grande-voie", wayRoute);
    expect(el).toBeDefined();
    // The way clusters like a route point at its center; its line geometry is drawn separately
    expect(el?.properties.elementType).toBe("route");
    expect(el?.geometry.type).toBe("Point");
    expect(el?.geometry.coordinates).toEqual([5.2, 45.2]);
    expect(el?.properties.grade).toBe("6b");
  });

  it("orders way geometry by the way node list instead of API response order", () => {
    const way = { type: "way", id: 10, nodes: [2, 1, 3] } as Extract<OsmFeature, { type: "way" }>;
    const nodes = [
      { type: "node", id: 1, lat: 45.1, lon: 5.1 },
      { type: "node", id: 3, lat: 45.3, lon: 5.3 },
      { type: "node", id: 2, lat: 45.2, lon: 5.2 },
      way,
    ] as unknown as OsmFeature[];
    expect(orderedWayCoordinates(way, nodes)).toEqual([
      [5.2, 45.2],
      [5.1, 45.1],
      [5.3, 45.3],
    ]);
  });

  it("clusters marker areas and gyms but leaves line contours in the regular source", () => {
    const marker = (elementType: MapElementFeature["properties"]["elementType"]): MapElementFeature => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [5, 45] },
      properties: {
        slug: elementType,
        name: elementType,
        elementType,
        fillColor: "#000",
        strokeColor: "#fff",
        href: "",
      },
    });
    const contour: MapElementFeature = {
      ...marker("sector"),
      geometry: {
        type: "LineString",
        coordinates: [
          [5, 45],
          [5.1, 45.1],
        ],
      },
    };

    const partitioned = partitionMapElements([marker("route"), marker("area"), marker("gym"), contour]);
    expect(partitioned.clustered.map((feature) => feature.properties.elementType)).toEqual(["route", "area", "gym"]);
    expect(partitioned.other).toEqual([contour]);
  });

  it("shows crag contours only when individual route markers can be seen", () => {
    const contour = CLIMBING_LAYERS.find((layer) => layer.id === "sectors-fill");
    const route = CLIMBING_LAYERS.find((layer) => layer.id === "routes");
    expect(contour?.minzoom).toBe(route?.minzoom);
    expect(CLIMBING_LAYERS.find((layer) => layer.id === "sectors-label")?.minzoom).toBe(route?.minzoom);
  });
});
