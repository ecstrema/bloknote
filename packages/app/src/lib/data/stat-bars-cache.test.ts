import { describe, expect, it } from "vitest";
import type { OsmFeature } from "osm-api";
import { computeSectorStats } from "@bloknote/osm-climbing";
import { barsFromStats } from "./stat-bars-cache.js";

function route(id: number, tags: Record<string, string>): OsmFeature {
  return { type: "node", id, lat: 0, lon: 0, tags } as OsmFeature;
}

describe("barsFromStats (issue #762 followup)", () => {
  it("aggregates the mini bar per difficulty level, not per raw rank (the Weir ice sector)", () => {
    // The Cascades Hiver sector of the Weir area: two ice climbs and three mixed ones, none easy
    const stats = computeSectorStats([
      route(1, { sport: "climbing", climbing: "route_bottom", "climbing:ice": "yes", "climbing:grade:ice": "WI4" }),
      route(2, { sport: "climbing", climbing: "route_bottom", "climbing:ice": "yes", "climbing:grade:ice": "WI5" }),
      route(3, { sport: "climbing", climbing: "route_bottom", "climbing:grade:mixed": "M6" }),
      route(4, { sport: "climbing", climbing: "route_bottom", "climbing:grade:mixed": "M6" }),
      route(5, { sport: "climbing", climbing: "route_bottom", "climbing:grade:mixed": "M7" }),
    ]);
    const bars = barsFromStats(stats);
    expect(bars.total).toBe(5);
    // All five climbs are advanced-or-harder on the ice checkpoints: nothing lands in the easy
    // levels anymore (coloring their raw ranks on the route scale read the whole sector green)
    expect(bars.levels).toEqual([0, 0, 4, 1, 0]);
    // The ice-family subset feeds the snowflake badge
    expect(bars.iceLevels).toEqual([0, 0, 4, 1, 0]);
    expect(bars.viaFerrataLevels).toEqual([0, 0, 0, 0, 0]);
  });

  it("aggregates routes and boulders on their own checkpoints into the same levels", () => {
    const stats = computeSectorStats([
      route(1, { sport: "climbing", climbing: "route_bottom", "climbing:sport": "yes", "climbing:grade:french": "6a" }),
      route(2, { sport: "climbing", climbing: "route_bottom", "climbing:sport": "yes", "climbing:grade:french": "8a" }),
      route(3, { sport: "climbing", climbing: "boulder", "climbing:grade:fb": "6A" }),
    ]);
    const bars = barsFromStats(stats);
    // 6a (rank 61) is an advanced route, 8a (87) pro territory, and the 6A boulder aggregates on
    // the boulder checkpoints into the intermediate level
    expect(bars.levels).toEqual([0, 1, 1, 1, 0]);
  });
});
