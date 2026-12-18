import { gradeTextToReference } from "#lib/data/db/grade-text.js";
import { goto } from "$app/navigation";
import { formatTagFilter, parseTagFilter } from "#lib/data/db/tag-filter.js";
import type { SearchFilters, TagFilter } from "#lib/data/db/types.js";
import { atproto } from "#lib/data/network/atproto.svelte.js";
import { settings } from "#lib/data/settings.svelte.js";
import type { StatGradeType } from "@bloknote/osm-climbing";
import { ROUTE_STYLE_LABELS } from "@bloknote/osm-climbing";

export type PremadeFilterKind = "ticked" | "bookmarked" | "commented" | "rated";

/** Comparison operator of the length filter (issue #684) */
export type LengthOp = ">=" | "<=" | "=";

/** URL query params holding the complete search query (issue #268) */
const URL_KEYS = [
  "q",
  "types",
  "styles",
  "tags",
  "mine",
  "gmin",
  "gmax",
  "len",
  "discipline",
  "within",
  "ungraded",
  "gyms",
] as const;
const DISCIPLINES: StatGradeType[] = ["route", "boulder", "ice", "aid", "viaFerrata"];

const SEARCH_TYPES: string[] = ["route", "area", "gym"];

interface SearchQuery {
  filters: SearchFilters;
  premades: PremadeFilterKind[];
  gradeText: { min: string; max: string };
  lengthText: string;
  lengthOp: LengthOp;
}

interface SearchResult {
  matches: Set<string>;
  visible: Set<string>;
  expand: Set<string>;
  status: "searching" | "paused" | "done";
}

interface ActiveSearchFilter {
  id: string;
  label: string;
  clear: () => void;
}

/** Kinds of premade "from your logbook" filters (issue #166); labels live in the search dialog */
const PREMADE_KINDS: PremadeFilterKind[] = ["ticked", "bookmarked", "commented", "rated"];

/** OSM ref of an atproto record subject, matching the `osm_ref` column of the local database */
function subjectRef(entry: { subject?: { type: string; id: number } }): string | undefined {
  return entry.subject ? `${entry.subject.type}-${entry.subject.id}` : undefined;
}

/**
 * The search state, shared between the sidebar quick input, the search dialog and the active
 * search indicator in the header (issue #166). A module singleton: the sidebar stays mounted
 * for the whole world section, and the dialog and indicator only read and write this state.
 */
class SearchState {
  filters = $state<SearchFilters>({ text: "", types: [], styles: [], tags: [] });
  gradeText = $state({ min: "", max: "" });
  /** Premade "from your logbook" filters currently enabled */
  premades = $state<PremadeFilterKind[]>([]);
  /** Raw text of the length filter, in the user's units (meters, or feet for imperial) */
  lengthText = $state("");
  /** Comparison applied to the length filter (issue #684) */
  lengthOp = $state<LengthOp>(">=");
  /** False until the query has been restored from the URL params, so that the sync effect does not wipe them */
  restored = $state(false);

  /** The streaming search result, written by the sidebar effect and read by the tree and the dialog */
  result = $state.raw<SearchResult>();
  /** Continues a paused search: set while a search is streaming, undefined when done */
  loadMore: (() => void) | undefined = $state(undefined);
  /** Lets the sidebar collapse search-expanded branches before the filters are removed */
  clearRevision = $state(0);
  clearPending = $state(false);
  /** Whether the search options dialog is open, shared by the sidebar button and the header indicator */
  optionsOpen = $state(false);
  #clearTimer: ReturnType<typeof setTimeout> | undefined;

  get hasFilters(): boolean {
    return (
      this.filters.types.length > 0 ||
      this.filters.gradeMin !== undefined ||
      this.filters.gradeMax !== undefined ||
      this.filters.styles.length > 0 ||
      this.filters.tags.length > 0 ||
      this.premades.length > 0 ||
      this.length !== undefined ||
      this.filters.discipline !== undefined ||
      !!this.filters.within ||
      this.filters.ungraded === true ||
      this.filters.gyms === true
    );
  }

  get active(): boolean {
    return this.filters.text.trim() !== "" || this.hasFilters;
  }

  get activeFilters(): ActiveSearchFilter[] {
    const filters: ActiveSearchFilter[] = [];
    if (!this.clearPending && this.filters.text.trim()) {
      filters.push({ id: "text", label: `“${this.filters.text.trim()}”`, clear: () => this.clearText() });
    }
    for (const type of this.filters.types) {
      filters.push({
        id: `type:${type}`,
        label: type === "route" ? "Routes" : type === "area" ? "Areas" : "Gyms",
        clear: () => (this.filters.types = this.filters.types.filter((value) => value !== type)),
      });
    }
    for (const style of this.filters.styles) {
      filters.push({
        id: `style:${style}`,
        label: ROUTE_STYLE_LABELS[style as keyof typeof ROUTE_STYLE_LABELS] ?? style,
        clear: () => (this.filters.styles = this.filters.styles.filter((value) => value !== style)),
      });
    }
    if (this.gradeText.min || this.gradeText.max) {
      const label =
        this.gradeText.min && this.gradeText.max
          ? `${this.gradeText.min}–${this.gradeText.max}`
          : this.gradeText.min
            ? `≥ ${this.gradeText.min}`
            : `≤ ${this.gradeText.max}`;
      filters.push({
        id: "grade",
        label,
        clear: () => {
          this.gradeText = { min: "", max: "" };
          this.filters.gradeMin = undefined;
          this.filters.gradeMax = undefined;
        },
      });
    }
    for (const tag of this.filters.tags) {
      const label = formatTagFilter(tag);
      filters.push({
        id: `tag:${label}`,
        label,
        clear: () => (this.filters.tags = this.filters.tags.filter((value) => value !== tag)),
      });
    }
    for (const premade of this.premades) {
      const label =
        premade === "ticked"
          ? "Logged by you"
          : premade === "bookmarked"
            ? "Bookmarked by you"
            : premade === "commented"
              ? "Commented by you"
              : "Rated by you";
      filters.push({
        id: `mine:${premade}`,
        label,
        clear: () => (this.premades = this.premades.filter((value) => value !== premade)),
      });
    }
    if (this.length !== undefined) {
      const symbol = this.lengthOp === ">=" ? "≥" : this.lengthOp === "<=" ? "≤" : "=";
      filters.push({
        id: "length",
        label: `Length ${symbol} ${this.lengthText.trim()} ${settings.imperial ? "ft" : "m"}`,
        clear: () => (this.lengthText = ""),
      });
    }
    if (this.filters.discipline) {
      filters.push({
        id: "discipline",
        label: this.filters.discipline,
        clear: () => (this.filters.discipline = undefined),
      });
    }
    if (this.filters.within) {
      const slug = this.filters.within;
      filters.push({
        id: "within",
        label: `Within ${slug.split("/").at(-1)?.replaceAll("-", " ") ?? "place"}`,
        clear: () => (this.filters.within = undefined),
      });
    }
    if (this.filters.ungraded) {
      filters.push({ id: "ungraded", label: "Ungraded", clear: () => (this.filters.ungraded = undefined) });
    }
    if (this.filters.gyms) {
      filters.push({ id: "gyms", label: "Gyms", clear: () => (this.filters.gyms = undefined) });
    }
    return filters;
  }

  /**
   * Length filter in canonical meters parsed from the raw text (feet are converted when the user
   * uses imperial units, issue #684), undefined when empty or invalid.
   */
  get length(): { op: LengthOp; value: number } | undefined {
    const raw = this.lengthText.trim().replace(",", ".");
    if (!raw) return undefined;
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) return undefined;
    return { op: this.lengthOp, value: settings.imperial ? value * 0.3048 : value };
  }

  /** OSM refs of the elements referenced by the enabled premade logbook filters */
  get mineRefs(): string[] {
    if (this.premades.length === 0 || !atproto.configured) return [];
    const refs = new Set<string>();
    for (const kind of this.premades) {
      const entries =
        kind === "ticked"
          ? atproto.ticks
          : kind === "bookmarked"
            ? atproto.stars
            : kind === "commented"
              ? atproto.comments
              : atproto.ratings;
      for (const entry of entries) {
        const ref = subjectRef(entry);
        if (ref) refs.add(ref);
      }
    }
    return [...refs];
  }

  /** The filters to send to the database worker: the stored filters plus the derived search terms */
  dbFilters(): SearchFilters {
    return { ...$state.snapshot(this.filters), mineRefs: this.mineRefs, length: this.length };
  }

  /**
   * Restores the search query from the URL params (issue #268): the query belongs to the tab,
   * so it is stored in the address bar instead of localStorage, which also made it leak
   * across tabs. The URL is the source of truth: when no search param is present the search
   * is reset, so that pages adopting a query from the URL (issue #391) also start clean.
   * Returns true when any search param was present.
   */
  restoreFromUrl(params: URLSearchParams): boolean {
    // The legacy `minlen` param still counts as a query, so old links restore their filter
    const hasAny = URL_KEYS.some((key) => params.has(key)) || params.has("minlen");
    this.restored = true;
    if (!hasAny) {
      this.filters = {
        text: "",
        types: [],
        styles: [],
        tags: [],
        gradeMin: undefined,
        gradeMax: undefined,
        discipline: undefined,
        within: undefined,
        ungraded: undefined,
        gyms: undefined,
      };
      this.premades = [];
      this.gradeText = { min: "", max: "" };
      this.lengthText = "";
      this.lengthOp = ">=";
      return false;
    }
    const list = (key: string) => params.get(key)?.split(",").map(decodeURIComponent).filter(Boolean) ?? [];
    this.filters = {
      text: params.get("q") ?? "",
      types: list("types").filter((t): t is SearchFilters["types"][number] => SEARCH_TYPES.includes(t)),
      styles: list("styles"),
      tags: list("tags")
        .map(parseTagFilter)
        .filter((tag): tag is TagFilter => !!tag),
      gradeMin: undefined,
      gradeMax: undefined,
      discipline: DISCIPLINES.find((type) => type === params.get("discipline")),
      within: params.get("within") || undefined,
      ungraded: params.get("ungraded") === "1" || undefined,
      gyms: params.get("gyms") === "1" || undefined,
    };
    this.premades = list("mine").filter((kind): kind is PremadeFilterKind =>
      PREMADE_KINDS.includes(kind as PremadeFilterKind),
    );
    this.gradeText = { min: params.get("gmin") ?? "", max: params.get("gmax") ?? "" };
    this.filters.gradeMin = gradeTextToReference(this.gradeText.min);
    this.filters.gradeMax = gradeTextToReference(this.gradeText.max);
    // The length carries its operator (`len=>=30`); the legacy `minlen` was always "longer than"
    const rawLength = params.get("len") ?? (params.has("minlen") ? `>=${params.get("minlen")}` : "");
    const lengthMatch = /^(>=|<=|=)?(.*)$/.exec(rawLength);
    this.lengthOp = (lengthMatch?.[1] as LengthOp | undefined) ?? ">=";
    this.lengthText = lengthMatch?.[2] ?? "";
    return true;
  }

  /** Writes the complete search query into the given URL (defaults to the current one); returns
   * whether the URL changed */
  writeToUrl(url: URL, query: SearchQuery = this): boolean {
    const before = url.href;
    const filters = query.filters;
    const setOrDelete = (key: string, value: string) => {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    };
    setOrDelete("q", filters.text.trim());
    setOrDelete("types", filters.types.join(","));
    setOrDelete("styles", filters.styles.join(","));
    setOrDelete("tags", filters.tags.map((tag) => encodeURIComponent(formatTagFilter(tag))).join(","));
    setOrDelete("mine", query.premades.join(","));
    setOrDelete("gmin", query.gradeText.min.trim());
    setOrDelete("gmax", query.gradeText.max.trim());
    setOrDelete("len", query.lengthText.trim() ? `${query.lengthOp}${query.lengthText.trim()}` : "");
    setOrDelete("discipline", filters.discipline ?? "");
    setOrDelete("within", filters.within ?? "");
    setOrDelete("ungraded", filters.ungraded ? "1" : "");
    setOrDelete("gyms", filters.gyms ? "1" : "");
    return url.href !== before;
  }

  /**
   * Effect body keeping the browser URL in sync with the search state (issue #268). A replacing
   * shallow goto avoids flooding the history on every keystroke. Writing back what was just
   * restored changes nothing: skipping the goto avoids a replaceState during hydration, which
   * Firefox rejects with NS_ERROR_ILLEGAL_VALUE.
   */
  syncUrl() {
    if (!this.restored) return;
    const url = new URL(window.location.href);
    if (!this.writeToUrl(url)) return;
    void goto(url, { state: history.state, replace: true, shallow: true });
  }

  clear() {
    this.#clearAfterCollapse(() => {
      this.filters = {
        text: "",
        types: [],
        styles: [],
        tags: [],
        gradeMin: undefined,
        gradeMax: undefined,
        discipline: undefined,
        within: undefined,
        ungraded: undefined,
        gyms: undefined,
      };
      this.gradeText = { min: "", max: "" };
      this.premades = [];
      this.lengthText = "";
      this.lengthOp = ">=";
    });
  }

  clearText() {
    this.#clearAfterCollapse(() => (this.filters.text = ""));
  }

  #clearAfterCollapse(clear: () => void) {
    this.clearPending = true;
    clearTimeout(this.#clearTimer);
    this.#clearTimer = setTimeout(() => {
      this.clearRevision++;
      requestAnimationFrame(() => {
        clear();
        this.clearPending = false;
      });
    }, 25);
  }
}

export const searchState = new SearchState();
