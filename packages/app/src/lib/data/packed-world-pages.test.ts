import { describe, expect, it } from "vitest";
import { isPackedWorldPageFile, isPackedWorldPagePath, packedWorldPageKeys } from "./packed-world-pages.js";

describe("packed world pages", () => {
  it("classifies the prerendered files", () => {
    expect(isPackedWorldPageFile("world/europe.html")).toBe(false);
    expect(isPackedWorldPageFile("world/europe/france.html")).toBe(false);
    expect(isPackedWorldPageFile("world/europe/france/auvergne-rhone-alpes.html")).toBe(false);
    expect(isPackedWorldPageFile("world/europe/france/auvergne-rhone-alpes/puy-de-dome.html")).toBe(false);
    expect(isPackedWorldPageFile("world/europe/france/auvergne-rhone-alpes/puy-de-dome/mont-botey-bouldering.html")).toBe(true);
    expect(isPackedWorldPageFile("world/europe/france/auvergne-rhone-alpes/puy-de-dome/mont-botey-bouldering/b.html")).toBe(true);
    expect(isPackedWorldPageFile("world/americas/north/united-states/washington/index.html")).toBe(true);
    expect(isPackedWorldPageFile("api/world/europe/data.json")).toBe(false);
  });

  it("classifies the url pathnames", () => {
    expect(isPackedWorldPagePath("/world", "/world")).toBe(false);
    expect(isPackedWorldPagePath("/world/europe", "/world")).toBe(false);
    expect(isPackedWorldPagePath("/world/europe/france", "/world")).toBe(false);
    expect(isPackedWorldPagePath("/world/europe/france/auvergne-rhone-alpes", "/world")).toBe(false);
    expect(isPackedWorldPagePath("/world/europe/france/auvergne-rhone-alpes/feed.xml", "/world")).toBe(false);
    expect(isPackedWorldPagePath("/world/europe/france/auvergne-rhone-alpes/puy-de-dome/mont-botey-bouldering", "/world")).toBe(true);
    expect(isPackedWorldPagePath("/world/europe/france/a/b/c/", "/world")).toBe(true);
  });

  it("builds the index keys of a packed page", () => {
    expect(packedWorldPageKeys("/world/europe/france/a/b", "/world")).toEqual([
      "europe/france/a/b.html",
      "europe/france/a/b/index.html",
    ]);
    expect(packedWorldPageKeys("/world/europe/france/a/b/", "/world")).toEqual([
      "europe/france/a/b.html",
      "europe/france/a/b/index.html",
    ]);
  });
});