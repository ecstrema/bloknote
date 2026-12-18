import type { ScaleId } from "@bloknote/holy-grade";
import { getGradeFromReference } from "@bloknote/holy-grade";
import { goto } from "$app/navigation";
import { resolve } from "$app/paths";
import type { GradeBin, StatGradeType, StatStyleKey } from "@bloknote/osm-climbing";
import { searchState } from "#lib/components/shell/sidebar/search-state.svelte.js";
import { localDb } from "./db/local-db.svelte.js";
import type { SearchFilters } from "./db/types.js";

interface SectorChartSelection {
  slug: string;
  gradeType?: StatGradeType;
  scale: ScaleId;
  bin?: GradeBin;
  style?: StatStyleKey;
  ungraded?: boolean;
  gyms?: boolean;
}

interface PreviousGradeFilters {
  min: string;
  max: string;
  gradeMin: number | undefined;
  gradeMax: number | undefined;
  discipline: StatGradeType | undefined;
  styles: string[];
  within: string | undefined;
  ungraded: boolean | undefined;
  types: SearchFilters["types"];
}

class SectorChartFilter {
  selection = $state<SectorChartSelection | undefined>();
  #previous: PreviousGradeFilters | undefined;

  setScope(slug: string) {
    if (this.selection && this.selection.slug !== slug) this.clear();
  }

  async toggle(selection: SectorChartSelection, count?: number, navigateToScope = false) {
    if (this.isSelected(selection)) {
      this.clear();
      return;
    }
    if (!this.#previous) {
      this.#previous = {
        min: searchState.gradeText.min,
        max: searchState.gradeText.max,
        gradeMin: searchState.filters.gradeMin,
        gradeMax: searchState.filters.gradeMax,
        discipline: searchState.filters.discipline,
        styles: [...searchState.filters.styles],
        within: searchState.filters.within,
        ungraded: searchState.filters.ungraded,
        types: [...searchState.filters.types],
      };
    }
    this.selection = selection;
    searchState.gradeText = selection.ungraded
      ? { min: "", max: "" }
      : {
      min: selection.bin && Number.isFinite(selection.bin.min)
        ? (getGradeFromReference(selection.bin.min + 1, selection.scale) ?? "")
        : "",
      max: selection.bin && Number.isFinite(selection.bin.max)
        ? (getGradeFromReference(selection.bin.max, selection.scale) ?? "")
        : "",
    };
    searchState.filters.gradeMin =
      !selection.ungraded && selection.bin && Number.isFinite(selection.bin.min)
        ? selection.bin.min + 1
        : undefined;
    searchState.filters.gradeMax =
      !selection.ungraded && selection.bin && Number.isFinite(selection.bin.max) ? selection.bin.max : undefined;
    searchState.filters.discipline = selection.gradeType;
    searchState.filters.styles = selection.style ? [selection.style] : [];
    searchState.filters.within = selection.slug;
    searchState.filters.ungraded = selection.ungraded || undefined;
    searchState.filters.types = selection.gyms ? ["gym"] : this.#previous.types;
    searchState.filters.gyms = selection.gyms || undefined;
    if (navigateToScope) {
      const url = new URL(resolve("/world/[...slug]", { slug: selection.slug }), window.location.href);
      searchState.writeToUrl(url);
      await goto(url);
      return;
    }
    if (count === 1) {
      const only = await localDb.getOnlyFilterMatch(searchState.dbFilters());
      if (only) {
        this.clear();
        await goto(resolve("/world/[...slug]", { slug: only.slug }));
      }
    }
  }

  isSelected(selection: SectorChartSelection) {
    return (
      this.selection?.slug === selection.slug &&
      this.selection.gradeType === selection.gradeType &&
      this.selection.bin?.id === selection.bin?.id &&
      this.selection.style === selection.style &&
      this.selection.ungraded === selection.ungraded
      && this.selection.gyms === selection.gyms
    );
  }

  clear() {
    this.selection = undefined;
    if (!this.#previous) return;
    searchState.gradeText = { min: this.#previous.min, max: this.#previous.max };
    searchState.filters.gradeMin = this.#previous.gradeMin;
    searchState.filters.gradeMax = this.#previous.gradeMax;
    searchState.filters.discipline = this.#previous.discipline;
    searchState.filters.styles = this.#previous.styles;
    searchState.filters.within = this.#previous.within;
    searchState.filters.ungraded = this.#previous.ungraded;
    searchState.filters.types = this.#previous.types;
    searchState.filters.gyms = undefined;
    this.#previous = undefined;
  }
}

export const sectorChartFilter = new SectorChartFilter();
