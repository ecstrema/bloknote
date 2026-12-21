import { describe, expect, it, vi } from "vitest";
import { dataClient } from "./data-client.js";
import { readApiJson } from "./server-files.js";

vi.mock("./server-files.js", () => ({ readApiJson: vi.fn() }));

/** The mocked data source: rejects like an unreachable static API, or answers like the server */
const readApiJsonMock = vi.mocked(readApiJson);

describe("dataClient.getNode", () => {
  it("serves the built-in world root offline: it is not part of the downloaded dataset", async () => {
    readApiJsonMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const root = await dataClient.getNode("");
    expect(root).toMatchObject({ type: "geographic", name: "world", nameId: 0 });
  });

  it("still returns nothing for real elements it has no copy of", async () => {
    readApiJsonMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await dataClient.getNode("europe")).toBeUndefined();
  });

  it("prefers the static api copy of the root when online", async () => {
    const onlineRoot = { type: "geographic", name: "world", nameId: 0, bbox: { x0: 0, x1: 1, y0: 0, y1: 1 } };
    readApiJsonMock.mockResolvedValue(onlineRoot);
    expect(await dataClient.getNode("")).toEqual(onlineRoot);
  });
});

describe("nodes below the subtree depth", () => {
  it("are read from the subtree.json of their ancestor, downloaded once", async () => {
    readApiJsonMock.mockReset();
    const crag = { type: "node", id: 1 };
    const sector = { type: "node", id: 2 };
    readApiJsonMock.mockImplementation(async (slug, file) =>
      slug === "a/b/c/d" && file === "subtree.json" ? { crag, "crag/sector": sector } : undefined,
    );
    expect(await dataClient.getNode("a/b/c/d/crag")).toEqual(crag);
    expect(await dataClient.getChildren("a/b/c/d/crag")).toEqual({ "a/b/c/d/crag/sector": sector });
    expect(await dataClient.getNode("a/b/c/d/missing")).toBeUndefined();
    expect(readApiJsonMock.mock.calls).toEqual([["a/b/c/d", "subtree.json"]]);
  });
});
