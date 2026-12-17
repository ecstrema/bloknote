import { describe, expect, it, vi, afterEach } from "vitest";
import type { OsmNode } from "osm-api";
import { cliffIsPending, moveCliffNode, resetCliffsForTests } from "./cliffs.svelte.js";
import { OsmUser } from "./network/osm.svelte.js";
import { getFeature } from "osm-api";

vi.mock("osm-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("osm-api")>();
  return { ...actual, getFeature: vi.fn() };
});

function makeCliffNode(id: number, lat = 48.4, lon = 2.6): OsmNode {
  return {
    type: "node",
    id,
    version: 1,
    lat,
    lon,
    changeset: 1,
    timestamp: "2026-01-01T00:00:00Z",
    uid: 1,
    user: "tester",
    tags: { natural: "cliff" },
  };
}

afterEach(() => {
  resetCliffsForTests();
  vi.unstubAllGlobals();
  vi.mocked(getFeature).mockReset();
});

describe("cliff pending edits", () => {
  it("marks a moved cliff node as a dirty OSM change under a cliff slug", async () => {
    vi.mocked(getFeature).mockResolvedValue([makeCliffNode(123)]);
    const osmUser = new OsmUser();
    await moveCliffNode(osmUser, "n123", { lat: 48.5, lon: 2.7 });

    const change = osmUser.changes.get("cliff/n123");
    expect(change?.initial ? (change.initial as OsmNode).id : undefined).toBe(123);
    expect(change?.final ? (change.final as OsmNode).lat : undefined).toBe(48.5);
    expect(change?.final ? (change.final as OsmNode).lon : undefined).toBe(2.7);
    expect(cliffIsPending("n123")).toBe(true);

    // A second drag builds on the previous position, keeping the original initial version
    await moveCliffNode(osmUser, "n123", { lat: 48.6, lon: 2.8 });
    const updated = osmUser.changes.get("cliff/n123")!;
    expect((updated.initial as OsmNode).id).toBe(123);
    expect((updated.final as OsmNode).lat).toBe(48.6);
  });
});
