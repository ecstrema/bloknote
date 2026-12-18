import { describe, expect, it } from "vitest";

import { describeChangeset } from "./changeset-comment.ts";

import type { FeatureDiff } from "#lib/data/network/osm.svelte.js";

/** Minimal stand-in of an OsmFeature: only the fields the comment builder reads */
type TestFeature = { type: "node" | "way" | "relation"; id: number; tags?: Record<string, string>; lat?: number };

const feature = (type: TestFeature["type"], id: number, tags: Record<string, string> = {}, lat = 1): TestFeature => ({
  type,
  id,
  tags,
  lat,
});

type TestDiff = Map<string, unknown>;

const diffOf = (initial: TestFeature, final: TestFeature): TestDiff => {
  const diff: TestDiff = new Map();
  if (initial.lat !== final.lat) diff.set("lat", { initial: initial.lat, final: final.lat });
  const keys = new Set([...Object.keys(initial.tags ?? {}), ...Object.keys(final.tags ?? {})]);
  const tags: Record<string, { initial: string | undefined; final: string | undefined }> = {};
  for (const key of keys) {
    if (initial.tags?.[key] !== final.tags?.[key]) tags[key] = { initial: initial.tags?.[key], final: final.tags?.[key] };
  }
  if (Object.keys(tags).length > 0) diff.set("tags", tags);
  return diff;
};

type TestChanges = Map<string, { initial?: TestFeature; final?: TestFeature }>;

const changed = (slug: string, initial: TestFeature | undefined, final: TestFeature | undefined) => ({
  changes: new Map([[slug, { initial, final }]]) as TestChanges,
  detailed: new Map([[slug, !initial ? ("created" as const) : !final ? ("deleted" as const) : diffOf(initial, final)]]),
});

/** Cast bridge between the test doubles and the real FeatureDiff/feature shapes */
function summarize(detailed: Map<string, unknown>, changes: Map<string, unknown>): string {
  return describeChangeset(detailed as Parameters<typeof describeChangeset>[0], changes as Parameters<typeof describeChangeset>[1]);
}

describe("describeChangeset", () => {
  it("describes a single created feature by type and name", () => {
    const { changes, detailed } = changed("europe/france/fontainebleau/crag-a", undefined, feature("node", -1, { name: "Crag A" }));
    expect(summarize(detailed, changes)).toBe('Create node "Crag A"');
  });

  it("summarizes several creations with their shared place and data quality", () => {
    const detailed = new Map<string, "created">();
    const changes: TestChanges = new Map();
    for (const [slug, final] of [
      ["europe/france/fontainebleau/crag-a", feature("node", -1, { name: "Crag A", "climbing:grade:french": "6a" })],
      ["europe/france/fontainebleau/crag-b", feature("node", -2)],
      ["europe/france/fontainebleau/crag-c", feature("way", -3, { name: "Cliff C" })],
    ] as const) {
      detailed.set(slug, "created");
      changes.set(slug, { initial: undefined, final });
    }
    expect(summarize(detailed, changes)).toBe("Climbing data in Fontainebleau: created 3 (1 unnamed, 1 graded)");
  });

  it("counts the modifications of several features", () => {
    const detailed = new Map<string, TestDiff>();
    const changes: TestChanges = new Map();
    detailed.set("europe/france/fontainebleau/a", diffOf(feature("node", 11, { name: "B" }, 1), feature("node", 11, { name: "B" }, 2)));
    changes.set("europe/france/fontainebleau/a", { initial: feature("node", 11, { name: "B" }, 1), final: feature("node", 11, { name: "B" }, 2) });
    detailed.set("europe/france/fontainebleau/b", new Map<string, unknown>([["tags", { name: { initial: "Old", final: "New" } }]]));
    changes.set("europe/france/fontainebleau/b", { initial: feature("node", 10, { name: "Old" }), final: feature("node", 10, { name: "New" }) });
    detailed.set("europe/france/fontainebleau/c", diffOf(feature("node", 12, { name: "C" }), feature("node", 12, { name: "C", "climbing:oriented": "yes" })));
    changes.set("europe/france/fontainebleau/c", {
      initial: feature("node", 12, { name: "C" }),
      final: feature("node", 12, { name: "C", "climbing:oriented": "yes" }),
    });

    expect(summarize(detailed, changes)).toBe("Climbing data in Fontainebleau: renamed 1, moved 1, edited tags on 1");
  });

  it("drops the place when the changes carry no region (cliffs, boulders)", () => {
    const detailed = new Map<string, "created">();
    const changes: TestChanges = new Map();
    for (const slug of ["cliff/n5", "rock/n6"]) {
      detailed.set(slug, "created");
      changes.set(slug, { final: feature("node", -1, { name: "Boulder" }) });
    }
    expect(summarize(detailed, changes)).toBe("Climbing data: created 2");
  });

  it("caps the comment at the 255 characters OSM allows", () => {
    const detailed = new Map<string, "created">();
    const changes: TestChanges = new Map();
    for (let i = 0; i < 100; i++) {
      const slug = `europe/france/fontainebleau/crag-${i}`;
      detailed.set(slug, "created");
      changes.set(slug, { final: feature("node", -i, { name: "A".repeat(40) }) });
    }
    const comment = summarize(detailed, changes);
    expect(comment.length).toBeLessThanOrEqual(255);
    expect(comment.startsWith("Climbing data in Fontainebleau: created 100")).toBe(true);
  });

  it("returns an empty comment when nothing is picked", () => {
    expect(summarize(new Map(), new Map())).toBe("");
  });

  it("falls back to the prettified slug for an unnamed creation", () => {
    const { changes, detailed } = changed("cliff/w5", undefined, feature("way", -1));
    expect(summarize(detailed, changes)).toBe('Create way "W5"');
  });

  it("describes a single deletion", () => {
    const { changes, detailed } = changed("europe/france/fontainebleau/crag-a", feature("node", 10, { name: "Crag A" }), undefined);
    expect(summarize(detailed, changes)).toBe('Delete node "Crag A"');
  });

  it("lists the aspects of a single modification", () => {
    const { changes, detailed } = changed(
      "europe/france/fontainebleau/crag-a",
      feature("node", 10, { name: "Old" }, 1),
      feature("node", 10, { name: "New" }, 2),
    );
    expect(summarize(detailed, changes)).toBe('Update node "New": renamed, moved');
  });
});
