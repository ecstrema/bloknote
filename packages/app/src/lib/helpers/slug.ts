/** Does not include the current slug. */
export function getParentSlugs(slug: string): string[] {
  if (slug === "") return [];

  const slugs = [""];
  let acc: string = "";
  for (const char of slug) {
    if (char === "/") {
      slugs.push(acc);
    }
    acc += char;
  }
  return slugs;
}

export function getParentSlug(slug: string): string | undefined {
  if (slug === "") return undefined;

  const lastSlashIndex = slug.lastIndexOf("/");

  // This is one of the first generation slugs, like "north-america" or "europe". Their parent is the world slug: ""
  if (lastSlashIndex === -1) return "";

  return slug.substring(0, lastSlashIndex);
}

/**
 * A route part of the dataset: the pipeline nests the parts of a route element (a route way, a
 * via ferrata relation) positionally under it (`route/0`, `ferrata/0/1`). Parts have no page of
 * their own, so they are kept out of the search index and resolve to nothing by OSM id.
 */
export function isRoutePartSlug(slug: string): boolean {
  const lastSegment = slug.slice(slug.lastIndexOf("/") + 1);
  return lastSegment !== "" && /^\d+$/.test(lastSegment);
}

/** The country region of a world slug: one level deeper under the Americas (continent, sub-continent). */
export function getCountrySlug(slug: string): string {
  const segments = slug.split("/");
  return (segments[0] === "americas" ? segments.slice(0, 3) : segments.slice(0, 2)).join("/");
}
