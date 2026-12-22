import type { Tags } from "osm-api";
import { getWebsite } from "./gym-tags.js";

const wikiUrl = (host: string, title: string) =>
  `https://${host}/wiki/${encodeURIComponent(title.trim().replaceAll(" ", "_"))}`;

/**
 * The page a tag value points to (issue #723): Wikipedia, Wikidata, Wikimedia Commons, Mapillary,
 * bleau.info, emails, phones and web addresses. Only https, mailto and tel links come out: the values are
 * user-edited, a `javascript:` value must never become a link.
 */
export function tagLink(key: string, value: string | undefined, tags: Tags = {}): string | undefined {
  const text = value?.trim();
  if (!text || text.includes(";")) return undefined;
  const wikipedia = /^wikipedia(?::([a-z-]+))?$/.exec(key);
  if (wikipedia) {
    const match = wikipedia[1] ? [text, wikipedia[1], text] : /^([a-z-]+):(.+)$/.exec(text);
    return match ? wikiUrl(`${match[1]}.wikipedia.org`, match[2]!) : undefined;
  }
  if (/^(?:[a-z_]+:)?wikidata$/.test(key)) return /^Q\d+$/.test(text) ? `https://www.wikidata.org/wiki/${text}` : undefined;
  if (/^wikimedia_commons(?::\d+)?$/.test(key)) {
    return /^(?:file|category):/i.test(text) ? wikiUrl("commons.wikimedia.org", text) : undefined;
  }
  // ref:bleau.info holds the slug of a Fontainebleau area page (`cuvier`, `111`), or the id of a
  // problem on a boulder or a route, whose page is /c/<id>.html
  if (key === "ref:bleau.info") {
    if (/^\d+$/.test(text) && tags.climbing !== "crag" && tags.climbing !== "area") {
      return `https://bleau.info/c/${text}.html`;
    }
    return /^[\w.-]+$/.test(text) ? `https://bleau.info/${text}` : undefined;
  }
  if (key === "mapillary") return /^\d+$/.test(text) ? `https://www.mapillary.com/app/?pKey=${text}` : undefined;
  if (/^(?:contact:)?email$/.test(key)) return /^[^\s@:]+@[^\s@]+\.[^\s@]+$/.test(text) ? `mailto:${text}` : undefined;
  if (/^(?:contact:)?(?:phone|mobile)$/.test(key)) {
    return /^\+?[\d\s().-]{4,}$/.test(text) ? `tel:${text.replace(/[^\d+]/g, "")}` : undefined;
  }
  // Websites may omit the scheme; any other tag only links when its value is a full address
  if (isWebsiteKey(key)) return getWebsite({ website: text });
  return /^https?:\/\/\S+$/i.test(text) && URL.canParse(text) ? text : undefined;
}

/** website, contact:website, url and the website:* family (website:x, website:menu, issue #731) */
const isWebsiteKey = (key: string) => /^(?:contact:)?website(?::.+)?$|^url$/.test(key);

/** The distinct web addresses of a feature's website tags */
export function websiteLinks(tags: Tags): string[] {
  const links = Object.entries(tags).map(([key, value]) => (isWebsiteKey(key) ? tagLink(key, value) : undefined));
  return [...new Set(links.filter((link) => link !== undefined))];
}

/** The Wikipedia article of a feature, in the given language when it is tagged (issue #723) */
export function wikipediaLink(tags: Tags, locale: string): string | undefined {
  const localized = `wikipedia:${locale}`;
  return tagLink(localized, tags[localized]) ?? tagLink("wikipedia", tags.wikipedia);
}

/** The bleau.info page of a feature: its ref:bleau.info, else its climbing:url:bleauinfo address */
export function bleauLink(tags: Tags): string | undefined {
  return (
    tagLink("ref:bleau.info", tags["ref:bleau.info"], tags) ??
    tagLink("climbing:url:bleauinfo", tags["climbing:url:bleauinfo"])
  );
}
