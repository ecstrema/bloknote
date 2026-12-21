import { describe, expect, it } from "vitest";
import {
  commonsImageKey,
  commonsTitleFromUrl,
  directCommonsImage,
  expandCommonsCategories,
  findMatchingImageTag,
  findNextImageTagKey,
  formatPath,
  getImagesFromTags,
  normalizeCommonsTitle,
  parsePath,
  topoPathColor,
} from "./topo-helpers.js";

describe("topo-helpers", () => {
  it("normalizes commons titles and URLs", () => {
    expect(normalizeCommonsTitle("https://commons.wikimedia.org/wiki/File:My_Crag.jpg")).toBe("File:My Crag.jpg");
    expect(commonsImageKey("File:My_Crag.jpg")).toBe(commonsImageKey("file:My Crag.jpg"));
  });

  it("extracts the Commons title from pasted URLs and titles (issue #460)", () => {
    expect(commonsTitleFromUrl("https://commons.wikimedia.org/wiki/File:My_Crag.jpg")).toBe("File:My Crag.jpg");
    expect(commonsTitleFromUrl("https://commons.m.wikimedia.org/wiki/File:My_Crag.jpg")).toBe("File:My Crag.jpg");
    expect(commonsTitleFromUrl("https://commons.wikimedia.org/wiki/Special:FilePath/My_Crag.jpg")).toBe(
      "File:My Crag.jpg",
    );
    expect(
      commonsTitleFromUrl(
        "https://upload.wikimedia.org/wikipedia/commons/3/3f/My_Crag.jpg",
      ),
    ).toBe("File:My Crag.jpg");
    expect(
      commonsTitleFromUrl(
        "https://upload.wikimedia.org/wikipedia/commons/thumb/3/3f/My_Crag.jpg/800px-My_Crag.jpg",
      ),
    ).toBe("File:My Crag.jpg");
    expect(commonsTitleFromUrl("File:My_Crag.jpg")).toBe("File:My Crag.jpg");
    expect(commonsTitleFromUrl("  file:My Crag.jpg  ")).toBe("file:My Crag.jpg");
    expect(commonsTitleFromUrl("https://example.com/crag.jpg")).toBeUndefined();
    expect(commonsTitleFromUrl("https://commons.wikimedia.org/wiki/Category:Crags")).toBeUndefined();
    expect(commonsTitleFromUrl("Crag.jpg")).toBeUndefined();
    expect(commonsTitleFromUrl("")).toBeUndefined();
  });

  it("extracts, matches, and increments image keys", () => {
    const tags = {
      wikimedia_commons: "File:Crag_A.jpg",
      "wikimedia_commons:path": "0.100,0.900|0.200,0.500A",
      "wikimedia_commons:1": "File:Crag_B.jpg",
    };
    const images = getImagesFromTags(tags);
    expect(images).toHaveLength(2);
    expect(images[0]!.key).toBe("wikimedia_commons");
    expect(images[1]!.key).toBe("wikimedia_commons:1");
    expect(findMatchingImageTag(tags, "file:Crag B.jpg")?.key).toBe("wikimedia_commons:1");
    expect(findNextImageTagKey(tags)).toBe("wikimedia_commons:2");
    expect(findNextImageTagKey({})).toBe("wikimedia_commons");
    expect(getImagesFromTags({ image: "https://example.com/crag.jpg" })).toEqual([
      {
        key: "image",
        pathKey: "image:path",
        title: "https://example.com/crag.jpg",
        normalizedTitle: "https://example.com/crag.jpg",
        drawable: false,
      },
    ]);
  });

  it("assigns stable distinct route colors", () => {
    expect(topoPathColor("route-a")).toBe(topoPathColor("route-a"));
    expect(topoPathColor("route-a")).not.toBe(topoPathColor("route-b"));
  });

  it("parses and formats route paths", () => {
    const raw = "0.100,0.900|0.500,0.500B:|0.600,0.200A";
    const parsed = parsePath(raw);
    expect(parsed).toEqual([
      { x: 0.1, y: 0.9, marker: "", dottedAfter: false },
      { x: 0.5, y: 0.5, marker: "B", dottedAfter: true },
      { x: 0.6, y: 0.2, marker: "A", dottedAfter: false },
    ]);
    expect(formatPath(parsed)).toBe(raw);
    expect(parsePath("2.0,0.5")).toEqual([]);
  });

  it("replaces a loaded Commons category by its files (issue #722)", () => {
    const images = getImagesFromTags({ wikimedia_commons: "Category:Crag", "wikimedia_commons:2": "File:Wall.jpg" });
    expect(expandCommonsCategories(images, {})).toEqual(images);
    expect(directCommonsImage(images[0]!, {})).toBeUndefined();
    const files = { "Category:Crag": ["File:A b.jpg", "File:C.jpg"] };
    const expanded = expandCommonsCategories(images, files);
    expect(expanded.map((img) => [img.key, img.title, img.drawable])).toEqual([
      ["wikimedia_commons#0", "File:A b.jpg", true],
      ["wikimedia_commons#1", "File:C.jpg", true],
      ["wikimedia_commons:2", "File:Wall.jpg", true],
    ]);
    expect(directCommonsImage(images[0]!, files)?.src).toContain("Special:FilePath/A%20b.jpg");
  });
});
