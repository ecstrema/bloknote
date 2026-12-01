import { describe, expect, it } from "vitest";
import { aggregateSubtreeStats, type SubtreeStatsRow } from "./subtree-stats.js";

const route = (slug: string, id: number): SubtreeStatsRow => ({
  slug,
  data: JSON.stringify({
    type: "node",
    id,
    lat: 0,
    lon: 0,
    tags: { sport: "climbing", climbing: "route_bottom", "climbing:grade:french": "6a" },
  }),
});

describe("aggregateSubtreeStats", () => {
  it("counts every descendant even when an intermediate hierarchy record is missing", () => {
    const europe = aggregateSubtreeStats(
      [
        { slug: "europe", data: JSON.stringify({ type: "geographic", name: "Europe" }) },
        route("europe/france/route", 1),
      ],
      "europe",
    );
    const world = aggregateSubtreeStats(
      [
        { slug: "europe", data: JSON.stringify({ type: "geographic", name: "Europe" }) },
        route("europe/france/route", 1),
        route("north-america/crag/route", 2),
      ],
      "",
    );

    expect(europe.stats.total).toBe(1);
    expect(world.stats.total).toBe(2);
    expect(world.children.europe.total).toBe(europe.stats.total);
  });
});
