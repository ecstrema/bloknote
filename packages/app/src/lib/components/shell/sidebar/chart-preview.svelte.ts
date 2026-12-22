import type { DataTree } from "#lib/types.js";
import { localDb } from "#lib/data/db/local-db.svelte.js";

class SidebarChartPreview {
  item = $state.raw<DataTree | undefined>();
  slug = $state<string | undefined>();
  left = $state(0);
  top = $state(0);
  #closeTimer: ReturnType<typeof setTimeout> | undefined;

  show(item: DataTree, slug: string, anchor: HTMLElement) {
    // Without the local dataset the popup would only repeat the download placeholder over and
    // over: not worth a popup until the charts can actually be computed (issue #706)
    if (!localDb.ready) return;
    clearTimeout(this.#closeTimer);
    if (this.slug === slug && this.item === item) return;
    const bounds = anchor.getBoundingClientRect();
    this.item = item;
    this.slug = slug;
    // The popup opens to the left of its anchor when there is room (issue #762: the area tables
    // of the world pages), falling back to the right beside the narrow sidebar rows
    const POPUP_WIDTH = 336; // w-80 (20rem) + border
    const GAP = 8;
    this.left =
      bounds.left - POPUP_WIDTH - GAP >= GAP
        ? bounds.left - POPUP_WIDTH - GAP
        : Math.min(bounds.right + GAP, window.innerWidth - POPUP_WIDTH - GAP);
    // Top-aligned with the anchor and never above it (issue #762): the renderer caps the popup
    // height to the space below the anchor instead of jumping up over the row
    this.top = Math.max(16, bounds.top - GAP);
  }

  scheduleClose() {
    clearTimeout(this.#closeTimer);
    this.#closeTimer = setTimeout(() => this.close(), 120);
  }

  keepOpen() {
    clearTimeout(this.#closeTimer);
  }

  close() {
    clearTimeout(this.#closeTimer);
    this.item = undefined;
    this.slug = undefined;
  }
}

export const sidebarChartPreview = new SidebarChartPreview();
