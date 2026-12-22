import { describe, expect, it } from "vitest";
import { bleauLink, tagLink, websiteLinks, wikipediaLink } from "./tag-links.js";

describe("tag links (issue #723)", () => {
  it("links the wiki tags", () => {
    expect(tagLink("wikipedia", "fr:Château de Lœwenstein")).toBe(
      "https://fr.wikipedia.org/wiki/Ch%C3%A2teau_de_L%C5%93wenstein",
    );
    expect(tagLink("wikipedia:de", "Burgruine Löwenstein")).toBe("https://de.wikipedia.org/wiki/Burgruine_L%C3%B6wenstein");
    expect(tagLink("wikipedia", "no language")).toBeUndefined();
    expect(tagLink("wikidata", "Q441306")).toBe("https://www.wikidata.org/wiki/Q441306");
    expect(tagLink("operator:wikidata", "Q1")).toBe("https://www.wikidata.org/wiki/Q1");
    expect(tagLink("wikimedia_commons:2", "Category:Crags")).toBe("https://commons.wikimedia.org/wiki/Category%3ACrags");
  });

  it("links web addresses, emails and phones, never other schemes", () => {
    expect(tagLink("website", "thecrag.com/crag")).toBe("https://thecrag.com/crag");
    expect(tagLink("image", "https://example.com/a.jpg")).toBe("https://example.com/a.jpg");
    expect(tagLink("description", "https://example.com and more")).toBeUndefined();
    expect(tagLink("website", "javascript:alert(1)")).toBeUndefined();
    expect(tagLink("website:x", "x.com/crag")).toBe("https://x.com/crag");
    expect(
      websiteLinks({ website: "https://a.com", "contact:website": "a.com", "website:x": "https://x.com/a", name: "https://b.com" }),
    ).toEqual(["https://a.com", "https://x.com/a"]);
    expect(tagLink("contact:email", "info@example.com")).toBe("mailto:info@example.com");
    expect(tagLink("phone", "+33 1 23 45 67 89")).toBe("tel:+33123456789");
    expect(tagLink("phone", "+33 1;+33 2")).toBeUndefined();
    expect(tagLink("mapillary", "123456")).toBe("https://www.mapillary.com/app/?pKey=123456");
    expect(tagLink("ref:bleau.info", "95.2ouest")).toBe("https://bleau.info/95.2ouest");
    expect(tagLink("ref:bleau.info", "111", { climbing: "crag" })).toBe("https://bleau.info/111");
    expect(tagLink("ref:bleau.info", "8841", { climbing: "boulder" })).toBe("https://bleau.info/c/8841.html");
    expect(tagLink("ref:bleau.info", "a/../b")).toBeUndefined();
    expect(bleauLink({ "climbing:url:bleauinfo": "https://bleau.info/c/15332.html" })).toBe(
      "https://bleau.info/c/15332.html",
    );
    expect(tagLink("name", "Crag")).toBeUndefined();
  });

  it("prefers the article in the reader's language", () => {
    const tags = { wikipedia: "fr:Château de Lœwenstein", "wikipedia:de": "Burgruine Löwenstein" };
    expect(wikipediaLink(tags, "de")).toContain("de.wikipedia.org");
    expect(wikipediaLink(tags, "en")).toContain("fr.wikipedia.org");
    expect(wikipediaLink({}, "en")).toBeUndefined();
  });
});
