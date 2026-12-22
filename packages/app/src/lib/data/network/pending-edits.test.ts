import { describe, expect, it } from "vitest";
import type { OsmNode } from "osm-api";
import { parsePendingEdits, serializePendingEdits } from "./pending-edits.js";

const node = (id: number) => ({ type: "node", id, lat: 45, lon: 5, tags: { name: `n${id}` } }) as unknown as OsmNode;

describe("stored pending edits (issue #728)", () => {
  it("reads back what it writes", () => {
    const raw = serializePendingEdits(
      new Map([
        ["fr/n1", { initial: node(1), final: undefined }],
        ["fr/n-2", { initial: undefined, final: node(-2) }],
      ]),
      new Map([["fr/b/n3", { from: "fr/a/n3", feature: node(3) }]]),
    );
    expect(parsePendingEdits(raw)).toEqual({
      changes: [
        ["fr/n1", node(1), undefined],
        ["fr/n-2", undefined, node(-2)],
      ],
      moves: [["fr/b/n3", "fr/a/n3", node(3)]],
    });
  });

  it("ignores the list earlier versions wrote, and broken entries", () => {
    expect(parsePendingEdits(JSON.stringify([["fr/n1", { initial: node(1), final: node(1) }]]))).toBeUndefined();
    expect(parsePendingEdits(JSON.stringify({ changes: [["broken"]], moves: [["x"]] }))).toEqual({ changes: [], moves: [] });
  });

  it("ignores what it cannot read", () => {
    expect(parsePendingEdits(null)).toBeUndefined();
    expect(parsePendingEdits("{")).toBeUndefined();
  });
});
