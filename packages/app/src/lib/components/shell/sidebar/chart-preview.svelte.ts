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
    // w-80 popup + 16px margin: keep it inside the viewport even when the anchor is a wide
    // children-table row that reaches the right edge of the window
    this.left = Math.min(bounds.right + 8, window.innerWidth - 336);
    this.top = Math.min(bounds.top, window.innerHeight - 520);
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
