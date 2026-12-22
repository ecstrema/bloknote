import type { CommonsImage } from "./topo-helpers.js";

/**
 * The state of the expanded topo image, held outside the page components (issue #746): the viewer
 * survives navigating between the pages of a sector and of its routes, so the image of the clicked
 * route stays open and its path stays selected, ready for editing.
 */
export const expandedTopo = $state<{
  /** The expanded image, undefined when the viewer is closed */
  image?: CommonsImage;
  /** Selected points of any path of the image, as `slug#index` (issue #725) */
  selection: string[];
  /** A route without a path on this image: the next tap on the image places its start */
  placingSlug?: string;
}>({ selection: [] });
