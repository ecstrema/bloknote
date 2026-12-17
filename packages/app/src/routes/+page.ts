import { dataClient } from "#lib/data/network/data-client.js";
import { getName } from "#lib/data/parse/data.js";
import type { PageLoad } from "./$types";

/** Well mapped areas: many graded routes and images, spread over the continents (issue #289).
 * The name comes from the place's static API node: read from the generated files while
 * prerendering, resolved from the local dataset or the static API on client navigation.
 * The country is derived from the slug and translated in the page. */
const PLACE_SLUGS = [
  "europe/spain/andalucia/malaga/el-chorro",
  "europe/poland/dolnoslaskie/sokoliki",
  "europe/italy/sardegna/ogliastra/ulassai",
  "asia/turkey/antalya/geyikbayr",
  "americas/north/united-states/new-hampshire/rumney",
  "africa/egypt/south-sinai/wadi-gnai",
];

export const load: PageLoad = async ({ fetch }) => {
  const places = await Promise.all(
    PLACE_SLUGS.map(async (slug) => {
      const node = await dataClient.getNode(slug, fetch);
      return { slug, name: node && getName(node) };
    }),
  );
  return { places };
};
