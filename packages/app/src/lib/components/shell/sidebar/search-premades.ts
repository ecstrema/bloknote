import type { PremadeFilterKind } from "./search-state.svelte.js";

/**
 * The premade "from your logbook" filters the user can toggle (issue #166), shared by the world
 * search dialog and the logbook advanced filter dialog (issue #777). A plain module: the i18n
 * extraction only processes runes files, and the dialog needs the list as a constant.
 */
export const PREMADE_FILTERS = [
  // @wc-context: Filter: climbs you logged
  { kind: "ticked", label: "Logged", icon: "icon-[lucide--check-circle-2]" },
  {
    kind: "bookmarked",
    label: "Bookmarked",
    icon: "icon-[lucide--bookmark]",
  },
  // @wc-context: Filter: climbs you rated
  { kind: "rated", label: "Rated", icon: "icon-[lucide--gauge]" },
  {
    kind: "commented",
    label: "Commented",
    icon: "icon-[lucide--message-circle]",
  },
] as const satisfies readonly {
  kind: PremadeFilterKind;
  label: string;
  icon: string;
}[];