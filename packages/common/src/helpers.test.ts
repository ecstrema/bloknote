import { expect, test } from "bun:test";
import { getAtUriRecordCreatedAt, readSubtree, subtreeLocation } from "./helpers.ts";

test("extracts a record creation timestamp from a TID-keyed AT-URI", () => {
  expect(
    getAtUriRecordCreatedAt(
      "at://did:plc:lri6yn6y7crlvk477cdgaikd/org.bloknote.osm.rating/3n3u4ipgbfr2s",
    ),
  ).toBe("2026-12-04T15:34:41.022Z");
});

test("returns undefined for AT-URIs without a valid TID record key", () => {
  expect(
    getAtUriRecordCreatedAt("at://did:plc:example/app.record/record-key"),
  ).toBeUndefined();
  expect(
    getAtUriRecordCreatedAt("not-an-at-uri/3n3u4ipgbfr2s"),
  ).toBeUndefined();
  expect(
    getAtUriRecordCreatedAt(
      "at://did:plc:example/app.record/3n3u4ipgbfr2s/extra",
    ),
  ).toBeUndefined();
});

test("locates the nodes below the subtree depth in their ancestor's subtree.json", () => {
  expect(subtreeLocation("")).toBeUndefined();
  expect(subtreeLocation("europe/spain/andalucia/malaga")).toBeUndefined();
  const location = subtreeLocation("europe/spain/andalucia/malaga/el-chorro")!;
  expect(location).toEqual({ ancestor: "europe/spain/andalucia/malaga", relative: "el-chorro" });

  const subtree = { "el-chorro": 1, "el-chorro/frontales": 2, "el-chorro/frontales/route": 3, "el-chorro-via-ferrata": 4 };
  expect(readSubtree(subtree, location, "data.json")).toBe(1);
  expect(readSubtree(subtree, location, "children.json")).toEqual({ "europe/spain/andalucia/malaga/el-chorro/frontales": 2 });
  const leaf = subtreeLocation("europe/spain/andalucia/malaga/el-chorro/frontales/route")!;
  expect(readSubtree(subtree, leaf, "children.json")).toEqual({});
  expect(readSubtree(subtree, subtreeLocation("europe/spain/andalucia/malaga/nowhere")!, "children.json")).toBeUndefined();
});
