<script lang="ts">
  import * as Sidebar from "#components/ui/sidebar/index.js";
  import type { ComponentProps } from "svelte";
  import { onMount } from "svelte";
  import { afterNavigate, goto } from "$app/navigation";
  import { page } from "$app/state";
  import { gradeTextToReference } from "#lib/data/db/grade-text.js";
  import { featureToType, getName } from "#lib/data/parse/data.js";
  import { getLocalizedName } from "#lib/data/parse/localized-name.js";
  import { resolve } from "$app/paths";
  import { untrack } from "svelte";
  import {
    INDENT_STEP_PX,
    ROW_HEIGHT,
    collectSidebarTreeRows,
    isTreeBranch,
    sidebarOpenNodes,
    toggleSidebarNode,
    type SidebarTreeRow,
  } from "./tree-rows.svelte.js";

  import Input from "#components/ui/input/input.svelte";
  import type { DataTree } from "#lib/types.js";
  import { restoreSidebarOrders, setSearchFilter, getBrowserUrl, addRouteFromSidebar, getItemUrl, getCliffWayUrl, getSidebarChildren, type SearchFilter } from "./utils";
  import AppSidebarNode from "./app-sidebar-node.svelte";
  import TreeRowMenu from "./tree-row-menu.svelte";
  import SearchDialog from "./search-dialog.svelte";
  import { searchState } from "./search-state.svelte.js";
  import { registerSearchInput } from "../sidebar-search-focus.js";
  import { getAppState } from "#lib/data/app-state.js";
  import { localDb, type FilterSearch } from "#lib/data/db/local-db.svelte.js";
  import { loginPrompt } from "#lib/data/login-prompt.svelte.js";
  import { settings } from "#lib/data/settings.svelte.js";
  import type { SearchFilters } from "#lib/data/db/types.js";
  import { getParentSlugs } from "#lib/helpers/slug.js";
  import { Button } from "#components/ui/button/index.js";
  import * as ContextMenu from "#components/ui/context-menu/index.js";
  import * as DropdownMenu from "#components/ui/dropdown-menu/index.js";
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import { ROUTE_STYLE_LABELS } from "@bloknote/osm-climbing";
  import { CONVERTIBLE_SCALES } from "#lib/data/grading-scale-ids.js";
  import SidebarBulkDialogs, { type BulkDialogKind } from "./sidebar-bulk-dialogs.svelte";
  import SidebarStatus from "./sidebar-status.svelte";
  import { SidebarSelection, setSidebarSelection, sidebarEditMode } from "./selection.svelte";
  import { sidebarChartPreview } from "./chart-preview.svelte.js";
  import { online } from "svelte/reactivity/window";
  import { cliffSelection, setSelectedCliff } from "#lib/components/selected-cliff.svelte.js";
  import { cliffWayEntry, createdCliffWays, editedCliffWays } from "#lib/data/cliff-ways.svelte.js";
  import type { OsmWay } from "osm-api";

  /** Above this many matches, the tree isn't opened automatically to reveal them */
  const EXPAND_LIMIT = 1000;

  let { ref = $bindable(null), ...restProps }: ComponentProps<typeof Sidebar.Root> & {} = $props();

  const appState = getAppState();
  const sidebar = Sidebar.useSidebar();
  const activeFilters = $derived(searchState.activeFilters);

  /** The search input of the tree, registered for the `/` keyboard shortcut (issue #693) */
  let searchInput = $state<HTMLInputElement | null>(null);
  $effect(() => {
    registerSearchInput(searchInput);
    return () => registerSearchInput(null);
  });

  // Reveal the current position when navigating: reopen the sidebar if it was collapsed.
  afterNavigate(() => {
    if (!sidebar.isMobile && !sidebar.open) sidebar.setOpen(true);
  });

  // Clearing the search closes everything except the active path
  let handledClearRevision = searchState.clearRevision;
  $effect(() => {
    const revision = searchState.clearRevision;
    if (revision === handledClearRevision) return;
    handledClearRevision = revision;
    untrack(() => {
      sidebarOpenNodes.clear();
      sidebarOpenNodes.add(page.params.slug ?? "");
      for (const slug of appState.breadcrumbs.slugs) sidebarOpenNodes.add(slug);
    });
  });

  /** Called by the search dialog: close it and show the results in the sidebar (also on mobile) */
  function showResults() {
    searchState.optionsOpen = false;
    if (sidebar.isMobile) sidebar.setOpenMobile(true);
    else sidebar.setOpen(true);
  }

  // Editing requires the OSM API: leave edit mode when the connection drops so rows go back to
  // navigating and the selection can't pile up without a way to apply bulk changes (issue #469).
  $effect(() => {
    if (!online.current && sidebarEditMode.enabled) {
      sidebarEditMode.enabled = false;
      selection.clear();
    }
  });

  onMount(() => {
    restoreSidebarOrders();
    // The search query belongs to the tab: it is restored from the URL params instead of
    // localStorage, which restored it in every open tab (issue #268)
    searchState.restoreFromUrl(getBrowserUrl().searchParams);
  });

  // Keep the URL in sync with the complete search query so it can be copied and shared.
  // A replacing shallow goto avoids flooding the history on every keystroke. Writing back what
  // was just restored changes nothing: skipping the goto avoids a replaceState during hydration,
  // which Firefox rejects with NS_ERROR_ILLEGAL_VALUE.
  $effect(() => searchState.syncUrl());

  // Grade inputs accept text like "6b" or "7A": they are converted to reference numbers here.
  $effect(() => {
    searchState.filters.gradeMin = gradeTextToReference(searchState.gradeText.min);
    searchState.filters.gradeMax = gradeTextToReference(searchState.gradeText.max);
  });

  /** The places matching the filters, and their ancestors so that the tree leads to them */
  $effect(() => {
    if (!searchState.active || !localDb.ready) {
      searchState.result = undefined;
      searchState.loadMore = undefined;
      return;
    }
    // dbFilters() reads every search input (filters, premade refs, min length): the effect
    // restarts whenever any of them changes (issue #166).
    const dbFilters = searchState.dbFilters();
    const matches = new Set<string>();
    const expand = new Set<string>();
    let pending: string[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let stale = false;
    let search: FilterSearch | undefined;

    function flush(status: "searching" | "paused" | "done") {
      // A stale run (restarted search or a loadMore click racing the debounce) must never write
      // its matches back: the result would revert to the previous search's values (issue #391)
      if (stale) return;
      clearTimeout(flushTimer);
      flushTimer = undefined;
      for (const slug of pending) {
        matches.add(slug);
        for (const parent of getParentSlugs(slug)) expand.add(parent);
      }
      pending = [];
      searchState.result = {
        matches: new Set(matches),
        expand: new Set(expand),
        visible: new Set([...matches, ...expand]),
        status,
      };
    }

    async function run() {
      flush("searching");
      try {
        const exhausted = await search!.next();
        flush(exhausted ? "done" : "paused");
      } catch (err) {
        console.error("Search failed:", err);
        flush("done");
      }
    }

    const timer = setTimeout(() => {
      search = localDb.filter(dbFilters, (slugs) => {
        pending.push(...slugs);
        // Batches are grouped so that the tree isn't rebuilt for each one
        flushTimer ??= setTimeout(() => flush("searching"), 150);
      });
      searchState.loadMore = run;
      run();
    }, 150);
    return () => {
      stale = true;
      clearTimeout(timer);
      clearTimeout(flushTimer);
      search?.cancel();
      // The new search run only replaces loadMore after its debounce: drop the stale one so a
      // "load more" click in between cannot run the previous search (issue #391)
      searchState.loadMore = undefined;
    };
  });

  // The root has no sidebar node, so nothing else loads its children (e.g. after a reload on a deep page).
  $effect(() => {
    appState.fetchChildren("");
  });

  /** Text-only fallback until the whole dataset is available locally: only covers nodes already loaded in this session. */
  function fallbackMatches(d: DataTree): boolean {
    const text = searchState.filters.text.trim().toLowerCase();
    const t = featureToType(d.feature);
    if (t === "route" || t === "gym") return getName(d.feature)?.toLowerCase().includes(text) ?? false;
    if (d.children) return Object.values(d.children).some((child) => fallbackMatches(child));
    return false;
  }

  const searchFilter: SearchFilter = {
    matches(slug, d) {
      if (!searchState.active) return true;
      if (localDb.ready) return searchState.result ? searchState.result.visible.has(slug) : true;
      return searchState.hasFilters ? true : fallbackMatches(d);
    },
    shouldExpand(slug) {
      const result = searchState.result;
      if (!result || result.matches.size > EXPAND_LIMIT) return false;
      return result.expand.has(slug);
    },
  };

  setSearchFilter({
    get current() {
      return searchFilter;
    },
  });

  // -------------------------------------------------------------------------------------------
  // Windowed tree (issue #529): the visible tree is flattened into rows and only the ones
  // intersecting the scroll viewport (± overscan) are mounted, so opening a whole country or a
  // big crag mounts a few hundred components at most instead of tens of thousands
  // -------------------------------------------------------------------------------------------
  const OVERSCAN_ROWS = 10;
  /** Rows of the flattened tree, in display order: recomputed from the reactive tree, the shared
   * open set, the search filter and the active path. The virtual row of the cliff way selected on
   * the map (issue #798) is spliced in right under the sector holding it. */
  const rows = $derived.by(() => {
    const base = collectSidebarTreeRows(
      appState.tree.root,
      searchFilter,
      appState.breadcrumbs.slugs,
      !!appState.osmUser.loggedIn,
    );
    const virtual = virtualCliffRow;
    if (!virtual || searchState.active) return base;
    const index = base.findIndex((row) => row.kind === "node" && row.slug === virtual.holderSlug);
    // The holder sector must be in the tree: its ancestors are expanded
    if (index === -1) return base;
    const row: SidebarTreeRow = {
      kind: "cliff",
      slug: virtual.key,
      depth: base[index]!.depth + 1,
      item: { feature: virtual.way } as DataTree,
      holderSlug: virtual.holderSlug,
    };
    return [...base.slice(0, index + 1), row, ...base.slice(index + 1)];
  });
  let scrollTop = $state(0);
  let viewportHeight = $state(0);
  const windowStart = $derived(Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN_ROWS));
  const windowEnd = $derived(
    Math.min(rows.length, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN_ROWS),
  );
  /** For each row, the index after its last descendant and its parent row: an open folder is a
   * section whose header sticks while its descendants scroll by (issue #715) */
  const spans = $derived.by(() => {
    const end: number[] = [];
    const parent: number[] = [];
    const stack: number[] = [];
    rows.forEach((row, i) => {
      while (stack.length && rows[stack.at(-1)!]!.depth >= row.depth) end[stack.pop()!] = i;
      parent[i] = stack.at(-1) ?? -1;
      stack.push(i);
    });
    for (const i of stack) end[i] = rows.length;
    return { end, parent };
  });
  const windowRows = $derived.by(() =>
    rows
      .slice(windowStart, windowEnd)
      .map((row, i) => ({ row, index: windowStart + i }))
      .filter(({ row }) => row.kind !== "node"),
  );
  /** The single tab stop of the tree (issue #718): the last focused row, else the current place,
   * else the first mounted row, so Tab always enters the tree once */
  let focusedSlug = $state<string>();
  const tabStopIndex = $derived.by(() => {
    const slug = focusedSlug ?? page.params.slug ?? "";
    const index = rows.findIndex((row) => row.kind === "node" && row.slug === slug);
    return index >= windowStart && index < windowEnd ? index : windowStart;
  });
  /** The item rows of the window and the ancestors of its first row, all rendered as sticky section
   * headers: a closed folder is a one-row section that never moves, and opening or closing one does
   * not remount it, so it keeps the focus (issue #718) */
  const sections = $derived.by(() => {
    const result: number[] = [];
    for (let i = spans.parent[windowStart] ?? -1; i >= 0; i = spans.parent[i]!) result.unshift(i);
    for (let i = windowStart; i < windowEnd; i++) if (rows[i]!.kind === "node") result.push(i);
    return result;
  });

  // Navigating reveals the active path: every ancestor of the current place stays open, and the
  // current place itself (breadcrumbs.slugs only carries the ancestors)
  $effect(() => {
    sidebarOpenNodes.add(page.params.slug ?? "");
    for (const slug of appState.breadcrumbs.slugs) sidebarOpenNodes.add(slug);
  });

  // Opening a folder whose children are not loaded yet fetches them (the recursive renderer did
  // it per node): fetchChildren itself aborts when the children are already fetched, and partial
  // children integrated from a visited page still need the full list
  $effect(() => {
    for (const row of rows) {
      if (row.kind !== "node" || !isTreeBranch(row.item)) continue;
      if (sidebarOpenNodes.has(row.slug) || searchFilter.shouldExpand(row.slug)) {
        appState.fetchChildren(row.slug);
      }
    }
  });

  // Keep the current place in view when navigating (the recursive renderer scrollIntoView'ed the
  // mounted row): center its flat row in the viewport. The recentering must only follow the
  // current slug (issue #677): re-running on every tree update (fetched children, opened folders,
  // search results) kept resetting the scroll while the user browsed.
  let centeredSlug: string | undefined;
  $effect(() => {
    if (!contentRef) return;
    const slug = page.params.slug ?? "";
    if (slug === centeredSlug) return;
    const index = rows.findIndex((row) => row.kind === "node" && row.slug === slug);
    if (index === -1) return;
    centeredSlug = slug;
    const target = Math.max(0, index * ROW_HEIGHT - viewportHeight / 2 + ROW_HEIGHT / 2);
    if (Math.abs(contentRef.scrollTop - target) > 1) contentRef.scrollTop = target;
    scrollTop = contentRef.scrollTop;
  });

  const selection = new SidebarSelection(() =>
    // The full row order, not just the mounted window: shift-range selection may span rows that
    // are scrolled out (the recursive renderer read the same order from the DOM)
    rows
      .filter((row) => row.kind === "node" && featureToType(row.item.feature) !== "geographic")
      .map((row) => row.slug),
  );
  setSidebarSelection(selection);

  let bulkDialog = $state<BulkDialogKind>(null);
  const styleOptions = Object.entries(ROUTE_STYLE_LABELS).filter(([k]) => k !== "other" && k !== "viaferrata");

  // -------------------------------------------------------------------------------------------
  // Selected cliff actions (issue #473 feedback): clicking a cliff on the map offers a few
  // options here, like attaching it to a sector relation ("move to ...")
  // -------------------------------------------------------------------------------------------
  /** The selected cliff resolved to its way: only ways can be attached to a sector relation */
  const selectedCliff = $derived.by(() => {
    const key = cliffSelection.key;
    if (!key) return undefined;
    let wayKey = key.includes("/w") ? key : undefined;
    if (!wayKey) {
      const nodeId = Number(key.slice(key.indexOf("/n") + 2));
      for (const [candidate, entry] of [...createdCliffWays, ...editedCliffWays]) {
        if (entry.nodes.some((node) => node.id === nodeId)) {
          wayKey = candidate;
          break;
        }
      }
    }
    if (!wayKey) return undefined;
    return { key: wayKey, name: cliffWayEntry(wayKey)?.way.tags?.name ?? "Unnamed cliff" };
  });

  /** The sector relations the cliff can be attached to: every loaded area of the open place, at
   * any depth — the attach dialog offers the same set (issue #797) */
  const sectorOptions = $derived.by(() => {
    const sectors: { slug: string; name: string }[] = [];
    for (const { node, slug } of appState.relationsInPlace()) {
      if (featureToType(node.feature) === "area") {
        sectors.push({ slug, name: getLocalizedName(node.feature) ?? "Unnamed" });
      }
    }
    return sectors;
  });

  /** The loaded relations of the open place currently holding the cliff way, shallowest first */
  const cliffHolderSlugs = $derived.by(() => {
    const way = selectedCliff;
    if (!way) return [];
    const wayId = Number(way.key.slice(way.key.indexOf("/w") + 2));
    return appState.cliffWayHolderSlugs(wayId);
  });

  /** The loaded sector relation currently holding the cliff way, if any */
  const attachedSectorName = $derived.by(() => {
    const slug = cliffHolderSlugs[0];
    return slug ? (getLocalizedName(appState.tree.getReactiveNode(slug)?.feature) ?? "the sector") : undefined;
  });

  /**
   * The virtual row of the cliff way selected on the map (issue #798): shown under the deepest
   * loaded relation of the open place holding it, so the cliff can be opened like a tree item and
   * its OSM tags edited on its page.
   */
  const virtualCliffRow = $derived.by(() => {
    const way = selectedCliff;
    if (!way || cliffHolderSlugs.length === 0) return undefined;
    const holderSlug = cliffHolderSlugs.reduce((deepest, slug) =>
      slug.split("/").length > deepest.split("/").length ? slug : deepest,
    );
    const entry = cliffWayEntry(way.key);
    if (!entry) return undefined;
    return { key: way.key, way: entry.way, holderSlug };
  });

  function moveToSector(slug: string) {
    if (!selectedCliff) return;
    appState.moveCliffWayToSector(selectedCliff.key, slug);
  }

  function detachFromSectors() {
    if (!selectedCliff) return;
    appState.detachCliffWayFromSectors(selectedCliff.key);
  }


  let contentRef = $state<HTMLElement | null>(null);
  let treeListRef = $state<HTMLElement | null>(null);
  let unindentPx = $state(0);
  /** The levels the unindent pushed back are in the compacted path; the sticky headers stack below */
  const unindentDepth = $derived(unindentPx / INDENT_STEP_PX);
  /** The deepest stuck header, which draws the line ending the sticky headers (issue #715) */
  let lastStuck = $state<number>();
  /** The tree layer is wider than the sidebar by its deepest indentation, so the rows still reach
   * the sidebar edge once translated: it changes with the rows, never on scroll (issue #714) */
  const maxUnindentPx = $derived(rows.reduce((max, row) => Math.max(max, row.depth), 0) * INDENT_STEP_PX);

  /** The row under the pointer, for the shared "…" menu (issue #714); kept while the menu is open */
  let hoveredIndex = $state<number>();
  /** Viewport position of the hovered row: the "…" dots are fixed to the viewport, so their top
   * follows the row while their horizontal spot stays at the right of the sidebar, whatever the
   * tree scroll (issue #715) */
  let hoveredTop = $state(0);
  let hoveredLeft = $state(0);
  let rowMenuOpen = $state(false);
  const menuRow = $derived.by(() => {
    const row = hoveredIndex === undefined ? undefined : rows[hoveredIndex];
    if (row?.kind !== "node") return undefined;
    const type = featureToType(row.item.feature);
    return type === "route" || type === "gym" ? undefined : row;
  });

  function trackHoveredRow(event: PointerEvent) {
    if (rowMenuOpen) return;
    const rowEl = (event.target as HTMLElement).closest<HTMLElement>("[data-row-index]");
    if (!rowEl) return;
    hoveredIndex = Number(rowEl.dataset.rowIndex);
    updateHoveredPosition(rowEl);
  }
  /** The "…" dots are `fixed`, placed from the viewport: the top tracks the hovered row and the
   * left pins them at the right of the sidebar (the same 10px inset as the group padding), not at
   * the right of the tree container, whose edge drifts left with the unindent (issue #714) */
  function updateHoveredPosition(rowEl: HTMLElement) {
    if (!contentRef) return;
    hoveredTop = rowEl.getBoundingClientRect().top;
    const visibleRight = contentRef.getBoundingClientRect().left + contentRef.clientWidth;
    hoveredLeft = visibleRight - 30; // 20px dot (w-5) + 10px inset
  }
  /** Path of the shallowest visible tree row, shown above the list while it is unindented (issue #436) */
  let pathSegments = $state<{ slug: string; name: string }[]>();
  let unindentRaf: number | undefined;
  /** The unindent offset last applied to the horizontal scroll: it is only re-applied when the
   * offset itself changes, so manual left-right panning is kept meanwhile (issue #742 test) */
  let appliedOffset = -1;
  /** While a vertical fling is running, the offset application is deferred to it (issue #742
   * test): a programmatic scroll would stop the momentum */
  let lastScrollAt = 0;
  let applyTimer: ReturnType<typeof setTimeout> | undefined;
  /** Height of the path overlay wrapper: from the scroller top to the tree bottom, so the path
   * can stay pinned at the top over the whole scroll range (issue #742 test) */
  let pathWrapperHeight = $state(0);
  /** The sticky path is clipped by an animated height, so appearing and rewrapping never shift the
   * tree (issue #742): the real height is measured and applied a frame later, so the change
   * transitions instead of popping */
  let pathInner = $state<HTMLElement | null>(null);
  let pathHeight = $state(0);
  /** How far the sticky section headers are pushed down by the path (issue #742) */
  const pathOffsetPx = $derived(pathSegments ? pathHeight : 0);

  $effect(() => {
    const el = pathInner;
    if (!el) return;
    // Applied directly: the path, its cover and the header slots must move in the same frame as
    // the scrolling rows, or text shows through the not-yet-covered strip while scrolling
    const observer = new ResizeObserver(() => (pathHeight = el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  });

  function computeUnindent() {
    unindentRaf = undefined;
    if (!contentRef) return;
    const containerRect = contentRef.getBoundingClientRect();
    if (containerRect.height <= 0) return;

    // The visible rows come from the row list and the list position (issue #714): no per-row
    // layout reads on scroll. The list is not transformed, so its top stays put.
    const listTop = treeListRef?.getBoundingClientRect().top ?? containerRect.top;
    pathWrapperHeight = contentRef.scrollTop + (listTop - containerRect.top) + rows.length * ROW_HEIGHT;
    const first = Math.max(0, Math.floor((containerRect.top - listTop) / ROW_HEIGHT));
    const last = Math.min(rows.length, Math.ceil((containerRect.bottom - listTop) / ROW_HEIGHT));
    let minDepth = Infinity;
    let minSlug: string | undefined;
    for (let index = first; index < last; index++) {
      if (rows[index]!.depth < minDepth) {
        minDepth = rows[index]!.depth;
        minSlug = rows[index]!.slug;
      }
    }
    unindentPx = Number.isFinite(minDepth) && minDepth > 0 ? minDepth * INDENT_STEP_PX : 0;
    // The deindent is a real horizontal scroll (issue #742 test): the scroller is scrolled by
    // the same offset the transform used to shift the tree, easing like it did (issue #732),
    // and the hidden rows can be panned back in by hand. While a vertical fling is running the
    // application is deferred: a programmatic scroll would stop the momentum, so the offset is
    // applied once the scrolling settles (the events stop when the glide ends)
    if (appliedOffset !== unindentPx) {
      clearTimeout(applyTimer);
      const el = contentRef;
      const apply = () => {
        appliedOffset = unindentPx;
        el.scroll({ left: unindentPx, behavior: "smooth" });
      };
      if (performance.now() - lastScrollAt < 100) applyTimer = setTimeout(apply, 120);
      else apply();
    }
    // A header is stuck while its row is above its slot and its section still reaches the slot
    const scrolled = containerRect.top - listTop;
    const base = unindentDepth;
    lastStuck = sections.findLast((index) => {
      const slot = pathOffsetPx + scrolled + (rows[index]!.depth - base) * ROW_HEIGHT;
      return rows[index]!.depth >= base && spans.end[index]! > index + 1 && index * ROW_HEIGHT < slot && spans.end[index]! * ROW_HEIGHT > slot;
    });
    // While the tree is unindented, the static path above the list shows where in the tree we
    // are: world › continent › sub › sub down to the last hidden row (issue #436) — the parent
    // of the shallowest visible row, the deepest parent of everything still on screen. The
    // shallowest row itself is visible, so it must not appear as the last segment. Every segment
    // is a link, like the breadcrumb segments of the top navigation (issue #466).
    const slugs = minSlug ? getParentSlugs(minSlug) : [];
    pathSegments =
      unindentPx > 0 && slugs.length > 0
        ? slugs.map((slug) => ({
            slug,
            name: getLocalizedName(appState.tree.getReactiveNode(slug)?.feature) ?? "…",
          }))
        : undefined;
  }

  $effect(() => {
    void rows;
    scheduleUnindent();
  });

  function scheduleUnindent() {
    if (unindentRaf !== undefined) return;
    unindentRaf = requestAnimationFrame(computeUnindent);
  }

  function handleScroll() {
    // Recomputed on every scroll event so the unindent and the floating path follow the scroll
    // without any added delay (issue #458). Non-scroll changes (opening nodes, resizing) also
    // recompute via scheduleUnindent. The scroll position drives the row window (issue #529).
    if (contentRef) scrollTop = contentRef.scrollTop;
    lastScrollAt = performance.now();
    // The dots are fixed to the viewport: keep them on the hovered row while it scrolls by
    if (hoveredIndex !== undefined && !rowMenuOpen) {
      const rowEl = contentRef?.querySelector<HTMLElement>(`[data-row-index="${hoveredIndex}"]`);
      if (rowEl) updateHoveredPosition(rowEl);
    }
    scheduleUnindent();
  }

  $effect(() => {
    const el = contentRef;
    if (!el) return;
    scrollTop = el.scrollTop;
    viewportHeight = el.clientHeight;
    scheduleUnindent();
    const ro = new ResizeObserver(() => {
      viewportHeight = el.clientHeight;
      scheduleUnindent();
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      clearTimeout(applyTimer);
      if (unindentRaf !== undefined) {
        cancelAnimationFrame(unindentRaf);
        unindentRaf = undefined;
      }
    };
  });

  /** Brings the flat row at `index` into the mounted window, then focuses its control (issue #529) */
  function focusRowIndex(index: number) {
    if (!contentRef) return;
    const clamped = Math.max(0, Math.min(index, rows.length - 1));
    // The row must clear the sticky headers of its ancestors (issue #715)
    const top = pathOffsetPx + (clamped - Math.max(0, rows[clamped]!.depth - unindentDepth)) * ROW_HEIGHT;
    const bottom = top + ROW_HEIGHT;
    if (top < scrollTop) contentRef.scrollTop = top;
    else if (bottom > scrollTop + viewportHeight) contentRef.scrollTop = bottom - viewportHeight;
    requestAnimationFrame(() => {
      const wrapper = contentRef?.querySelector<HTMLElement>(`[data-row-index="${clamped}"]`);
      if (!wrapper) return;
      wrapper.querySelector<HTMLElement>("a, button, input")?.focus({ preventScroll: true });
    });
  }

  // Keyboard navigation works on the flat row list: the target row may be scrolled out of the
  // mounted window, so it is scrolled in first and focused once it is rendered (issue #529)
  function handleTreeKeydown(event: KeyboardEvent) {
    const target = event.target as HTMLElement | null;
    // The rename input handles its own caret movement
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
    const current = target?.closest<HTMLElement>("[data-tree-depth]");
    if (!current) return;

    const slug = current.dataset.treeSlug;
    const index = rows.findIndex((row) => row.kind === "node" && row.slug === slug);
    if (index === -1) return;
    const row = rows[index]!;
    const currentDepth = row.depth;

    const focusItem = (i: number) => {
      if (i < 0 || i >= rows.length) return;
      event.preventDefault();
      focusRowIndex(i);
    };

    switch (event.key) {
      case "ArrowDown":
        focusItem(index + 1);
        break;
      case "ArrowUp":
        focusItem(index - 1);
        break;
      case "Home":
        focusItem(0);
        break;
      case "End":
        focusItem(rows.length - 1);
        break;
      case "ArrowRight":
        // Opening and closing keep the focus on the folder (issue #718): its row remounts as a
        // sticky section header, so it is focused again
        if (isTreeBranch(row.item) && !sidebarOpenNodes.has(row.slug)) {
          event.preventDefault();
          sidebarOpenNodes.add(row.slug);
          focusRowIndex(index);
        } else if (rows[index + 1]?.kind === "node" && rows[index + 1]!.depth > currentDepth) {
          focusItem(index + 1);
        }
        break;
      case "ArrowLeft":
        if (isTreeBranch(row.item) && sidebarOpenNodes.has(row.slug)) {
          event.preventDefault();
          sidebarOpenNodes.delete(row.slug);
          focusRowIndex(index);
        } else {
          for (let i = index - 1; i >= 0; i--) {
            if (rows[i]!.kind === "node" && rows[i]!.depth < currentDepth) {
              focusItem(i);
              break;
            }
          }
        }
        break;
    }
  }

  function handleTreeContextMenu(event: MouseEvent, triggerHandler?: (e: MouseEvent) => void) {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-sidebar-slug]");
    const targetSlug = target?.dataset.sidebarSlug;
    if (!targetSlug) {
      if (selection.size === 0) return;
    } else if (!selection.has(targetSlug)) {
      selection.clear();
      selection.toggle(targetSlug);
    }
    triggerHandler?.(event);
  }

  /** The add buttons closing an active-path area block (issue #301), now a pseudo row (issue #529) */
  function addRowRoute(row: SidebarTreeRow) {
    addRouteFromSidebar(appState, row.item, row.slug);
  }

  async function addRowSector(row: SidebarTreeRow) {
    const newSlug = appState.createArea(row.item, row.slug);
    const feature = row.item.children?.[newSlug]?.feature;
    if (feature && feature.type !== "geographic") {
      void goto(getItemUrl(row.slug, feature), { state: page.state, shallow: true, replace: true });
    }
  }
</script>

<!-- Toggles the iOS-style edit mode (issues #465, #471): shown in the group label and in the
     floating breadcrumb path, so it stays accessible while the tree is scrolled -->
{#snippet editModeButton()}
  <Button
    class="ms-auto"
    variant={sidebarEditMode.enabled ? "default" : "ghost"}
    size="icon-xs"
    aria-label="Edit items"
    aria-pressed={sidebarEditMode.enabled}
    title="Edit items"
    onclick={() => {
      sidebarEditMode.enabled = !sidebarEditMode.enabled;
      if (!sidebarEditMode.enabled) selection.clear();
    }}
  >
    <span class="icon-[lucide--pencil-line] size-3.5"></span>
  </Button>
{/snippet}

<Sidebar.Root bind:ref {...restProps}>
  <Sidebar.Header>
    <div class="flex items-center gap-1">
      <div class="relative grow">
        <Input
          bind:ref={searchInput}
          placeholder={localDb.status === "downloading" ? "Search (preparing all data...)" : "Search..."}
          class="w-full pr-8"
          bind:value={
            () => (searchState.clearPending ? "" : searchState.filters.text),
            (value) => {
              searchState.clearPending = false;
              searchState.filters.text = value;
            }
          }
        />
        {#if searchState.filters.text && !searchState.clearPending}
          <button
            type="button"
            aria-label="Clear search"
            class="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            onclick={() => searchState.clearText()}
          >
            <span class="icon-[lucide--x] shrink-0 size-4"></span>
          </button>
        {/if}
      </div>
      <!-- Opens the search dialog with all the options (issue #166). Highlighted while a search is
           active. Same style as the logbook's advanced search button (issue #776) -->
      <Button
        variant={searchState.hasFilters ? "default" : "ghost"}
        size="icon-sm"
        aria-label="Search options"
        title="Search options"
        onclick={() => (searchState.optionsOpen = true)}
      >
        <span class="icon-[lucide--sliders-horizontal] shrink-0 size-4"></span>
      </Button>
      {#if sidebar.isMobile}
        <!-- Larger touch target and icon: the close button was hard to hit on phones (issue #81) -->
        <Button
          variant="ghost"
          size="icon"
          class="size-11"
          aria-label="Close sidebar"
          onclick={() => sidebar.setOpenMobile(false)}
        >
          <span class="icon-[lucide--x] shrink-0 size-6"></span>
        </Button>
      {/if}
    </div>
  </Sidebar.Header>
  <Sidebar.Content bind:ref={contentRef} onscroll={handleScroll} class="relative overflow-x-auto">
    {#if searchState.active}
      <div class="flex flex-col gap-2 border-b px-3 py-2">
        <div class="flex flex-wrap gap-1">
          {#each activeFilters as filter (filter.id)}
            <Button size="xs" variant="ghost" class="h-6 px-2" onclick={filter.clear}>
              {filter.label}
              <span class="icon-[lucide--x] shrink-0 size-3"></span>
            </Button>
          {/each}
        </div>
        {#if searchState.result}
          <span class="text-xs font-medium text-muted-foreground">
            {searchState.result.status === "searching" ? "Searching… " : ""}{searchState.result.matches.size} results
          </span>
        {/if}
      </div>
    {/if}
    {#if searchState.active && !localDb.ready && localDb.status !== "error"}
      <div class="flex flex-col gap-2 px-4 py-2 text-sm text-muted-foreground">
        <span>
          {searchState.hasFilters
            ? "Filters need all the data."
            : "Results only include areas you have already opened."}
        </span>
        {#if localDb.status === "downloading"}
          <span>Downloading all data...</span>
        {:else if settings.lowData || !localDb.persistent}
          <Button size="xs" variant="outline" onclick={() => localDb.download()}>
            Download all data to search everywhere
          </Button>
        {/if}
      </div>
    {:else if searchState.result?.status === "done" && searchState.result.matches.size === 0}
      <span class="px-4 py-2 text-sm text-muted-foreground">No results</span>
    {/if}
    {#if searchState.result && searchState.result.matches.size > EXPAND_LIMIT}
      <span class="px-4 py-2 text-sm text-muted-foreground">
        Too many results to open automatically. Open the areas you want to see.
      </span>
    {/if}
    {#if !(searchState.result?.status === "done" && searchState.result.matches.size === 0)}
      <Sidebar.Group>
        <Sidebar.GroupLabel class="gap-2">
          <a href={resolve("world")}>{getLocalizedName(appState.tree.root.feature)}</a>
          <!-- iOS-style edit mode: tapping rows selects them for the bulk actions (issue #465).
               Only shown on mobile: on desktop, drag & drop and the context menu are available.
               Editing needs the OSM API, so the edit button is hidden offline (issue #469). -->
          {#if sidebar.isMobile && online.current}
            {@render editModeButton()}
          {:else}
            <span class="ms-auto"></span>
          {/if}
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Collapse all"
            title="Collapse all"
            onclick={() => sidebarOpenNodes.clear()}
          >
            <span class="icon-[lucide--chevrons-down-up] size-3.5"></span>
          </Button>
        </Sidebar.GroupLabel>
        <Sidebar.GroupContent>
          <ContextMenu.Root>
            <ContextMenu.Trigger>
              {#snippet child({ props })}
                <!-- The unindent is a horizontal scroll of the scroller (issue #742 test): the rows
                     keep their full indentation and the scroller is scrolled left by the offset,
                     so the hidden rows can be panned back by hand. The scroll eases like the old
                     transform (issue #732). The names are not truncated, so scrolling reveals
                     more of them; the layer is wider by the deepest indentation plus the group
                     padding, so fully scrolled the rows still reach the sidebar edge. -->
                <div
                  {...props}
                  role="tree"
                  tabindex="-1"
                  class="relative"
                  onpointerover={trackHoveredRow}
                  onfocusin={(e) =>
                    (focusedSlug = (e.target as HTMLElement).closest<HTMLElement>("[data-tree-slug]")?.dataset.treeSlug ?? focusedSlug)}
                  onpointerleave={() => !rowMenuOpen && (hoveredIndex = undefined)}
                  onkeydown={handleTreeKeydown}
                  oncontextmenu={(e) =>
                    handleTreeContextMenu(e, props.oncontextmenu as ((ev: MouseEvent) => void) | undefined)}
                >
                  <!-- Windowed rows of the flattened tree (issue #529): absolute rows over a
                       spacer of the full list height, only the viewport ± overscan is mounted -->
                  <div
                    bind:this={treeListRef}
                    class="relative isolate"
                    style:height="{rows.length * ROW_HEIGHT}px"
                    style:width="calc(100% + {maxUnindentPx + 6}px)"
                  >
                    {#each windowRows as { row, index } (`${row.kind}:${row.slug}`)}
                      <div class="absolute inset-x-0" style:top="{index * ROW_HEIGHT}px" data-row-index={index}>
                        {#if row.kind === "addButtons"}
                          <!-- Aligned with the sibling rows, not indented like a child of the last item (issue #301) -->
                          <div
                            class="flex h-6.5 items-center gap-1 px-1.5"
                            style:padding-left="{row.depth * INDENT_STEP_PX}px"
                          >
                            <button
                              type="button"
                              class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-dashed border-border px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                              onclick={() => addRowRoute(row)}
                            >
                              <span aria-hidden="true" class="icon-[lucide--plus] shrink-0 size-3"></span>
                              Route
                            </button>
                            {#if !(row.item.feature.type !== "geographic" && row.item.feature.tags?.climbing === "crag")}
                              <button
                                type="button"
                                class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-dashed border-border px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                                onclick={() => addRowSector(row)}
                              >
                                <span aria-hidden="true" class="icon-[lucide--plus] shrink-0 size-3"></span>
                                Sector
                              </button>
                            {/if}
                          </div>
                        {:else if row.kind === "cliff"}
                          <!-- Virtual row of the cliff way selected on the map (issue #798): opens
                               its page, where the OSM tags are editable -->
                          {@const cliffWay = row.item.feature as OsmWay}
                          <a
                            href={getCliffWayUrl(row.holderSlug!, row.slug)}
                            class="flex h-6.5 items-center gap-1.5 px-1.5 text-sm hover:bg-accent"
                            class:bg-accent={page.url.searchParams.get("id") === row.slug}
                            style:padding-left="{row.depth * INDENT_STEP_PX + 6}px"
                          >
                            <span aria-hidden="true" class="icon-[lucide--mountain] size-3.5 shrink-0 text-muted-foreground"></span>
                            <span class="truncate">{cliffWay.tags?.name ?? "Unnamed cliff"}</span>
                          </a>
                        {:else}
                          <span class="py-2 text-sm text-muted-foreground" style:padding-left="{row.depth * INDENT_STEP_PX + 6}px">
                            No children
                          </span>
                        {/if}
                      </div>
                    {/each}
                    <!-- Item rows are sections whose header sticks below the shallower ones
                         (issue #715): the browser sticks and pushes them out, nothing runs per
                         scroll frame. The levels pushed back by the unindent stick above the
                         viewport, in the compacted path. Shallower sections paint above deeper ones,
                         so a header pushed out slides under its parent. -->
                    {#each sections as index (rows[index]!.slug)}
                      <div
                        class="pointer-events-none absolute inset-x-0"
                        style:top="{index * ROW_HEIGHT}px"
                        style:height="{(spans.end[index]! - index) * ROW_HEIGHT}px"
                        style:z-index={100 - rows[index]!.depth}
                      >
                        <div
                          class="pointer-events-auto sticky bg-sidebar data-stuck:shadow-[0_1px_0_var(--color-sidebar-border)]"
                          style:top="{pathOffsetPx + (rows[index]!.depth - unindentDepth) * ROW_HEIGHT}px"
                          data-row-index={index}
                          data-stuck={lastStuck === index || undefined}
                        >
                          <AppSidebarNode row={rows[index]!} tabStop={index === tabStopIndex} />
                        </div>
                      </div>
                    {/each}
                  </div>
                  {#if menuRow}
                    <TreeRowMenu row={menuRow} top={hoveredTop} left={hoveredLeft} bind:open={rowMenuOpen} />
                  {/if}
                </div>
              {/snippet}
            </ContextMenu.Trigger>
            <ContextMenu.Content>
              <ContextMenu.Label>{selection.size} selected</ContextMenu.Label>
              <ContextMenu.Separator />
              {#if appState.osmUser.loggedIn}
                <ContextMenu.Item onclick={() => (bulkDialog = "move-folder")}>
                  <span class="icon-[lucide--folder-input] shrink-0 size-4"></span>
                  Move to folder...
                </ContextMenu.Item>
                <ContextMenu.Item onclick={() => (bulkDialog = "new-sector")}>
                  <span class="icon-[lucide--folder-plus] shrink-0 size-4"></span>
                  Move to new sector...
                </ContextMenu.Item>
                <ContextMenu.Item onclick={() => (bulkDialog = "suggest-sectors")}>
                  <span class="icon-[lucide--wand-sparkles] shrink-0 size-4"></span>
                  Suggest sectors...
                </ContextMenu.Item>
                <ContextMenu.Separator />
                <ContextMenu.Sub>
                  <ContextMenu.SubTrigger>Change grading system</ContextMenu.SubTrigger>
                  <ContextMenu.SubContent>
                    {#each CONVERTIBLE_SCALES as scale (scale.id)}
                      <ContextMenu.Item onclick={() => appState.bulkChangeGradingScale(selection.slugs, scale.id)}>
                        {scale.name} ({scale.id})
                      </ContextMenu.Item>
                    {/each}
                  </ContextMenu.SubContent>
                </ContextMenu.Sub>
                <ContextMenu.Sub>
                  <ContextMenu.SubTrigger>Change climbing type</ContextMenu.SubTrigger>
                  <ContextMenu.SubContent>
                    {#each styleOptions as [key, label] (key)}
                      <ContextMenu.Item onclick={() => appState.bulkSetClimbingType(selection.slugs, key)}>
                        {label}
                      </ContextMenu.Item>
                    {/each}
                  </ContextMenu.SubContent>
                </ContextMenu.Sub>
                <ContextMenu.Separator />
                <ContextMenu.Item variant="destructive" onclick={() => (bulkDialog = "delete")}>
                  <span class="icon-[lucide--trash-2] shrink-0 size-4"></span>
                  Delete selected...
                </ContextMenu.Item>
              {/if}
              {#if atproto.configured}
                <ContextMenu.Item onclick={() => (bulkDialog = "add-ticks")}>Add logs...</ContextMenu.Item>
                <ContextMenu.Item onclick={() => (bulkDialog = "bookmark")}>Bookmark...</ContextMenu.Item>
              {/if}
              {#if !appState.osmUser.loggedIn && !atproto.configured}
                <ContextMenu.Item onclick={() => loginPrompt.open("osm")}>Log in to edit selected items</ContextMenu.Item>
              {/if}
              <ContextMenu.Separator />
              <ContextMenu.Item onclick={() => selection.clear()}>Clear selection</ContextMenu.Item>
            </ContextMenu.Content>
          </ContextMenu.Root>
        </Sidebar.GroupContent>
      </Sidebar.Group>
    {/if}
    {#if searchState.result?.status === "paused"}
      <div class="flex flex-col gap-2 px-4 py-2 text-sm text-muted-foreground">
        <span>{searchState.result.matches.size} matches so far</span>
        <Button size="xs" variant="outline" onclick={() => searchState.loadMore?.()}>Load more results</Button>
      </div>
    {/if}
    <!-- The compacted path of the rows hidden by the unindent, sticky above the section headers
         (issues #436, #466). It is an overlay of the whole scroller (the wrapper spans from the
         top to the tree bottom), so it stays pinned at the top from the moment it appears and
         appearing or rewrapping never shifts the tree (issue #742): only its height animates,
         clipping the contents meanwhile. The header slots below are offset by its measured
         height (pathOffsetPx). It cancels the group padding and spans the full scroll width, so
         with the tree scrolled left it stays pinned (sticky left) over the whole horizontal
         range and nothing shows beside it. -->
    <div
      class="pointer-events-none absolute top-0 -left-1.5"
      style:height="{pathWrapperHeight}px"
      style:width="calc(100% + {maxUnindentPx + 6}px)"
    >
      <div
        class="sticky left-0 top-0 overflow-hidden"
        style:width="calc(100% - {maxUnindentPx + 6}px)"
        style:height="{pathSegments ? pathHeight : 0}px"
      >
        <div
          bind:this={pathInner}
          class="pointer-events-auto flex flex-wrap items-center gap-x-1 border-b bg-sidebar px-3 py-1.5 text-xs leading-4 text-muted-foreground"
        >
          {#each pathSegments ?? [] as segment, index (segment.slug)}
            {#if index > 0}<span aria-hidden="true">›</span>{/if}
            <a
              class="hover:text-foreground hover:underline"
              href={resolve("/world/[...slug]", { slug: segment.slug })}
            >
              {segment.name}
            </a>
          {/each}
          <!-- Floating with the breadcrumbs keeps the edit button accessible while scrolled (issue #471) -->
          {#if sidebar.isMobile && online.current}
            {@render editModeButton()}
          {/if}
        </div>
      </div>
    </div>
  </Sidebar.Content>
  {#if selectedCliff}
    <div class="border-t bg-sidebar p-2">
      <div class="flex items-center justify-between gap-2 text-xs">
        <span class="flex min-w-0 items-center gap-1.5 font-medium">
          <span aria-hidden="true" class="icon-[lucide--mountain] size-3.5 shrink-0"></span>
          <span class="truncate">{selectedCliff.name}</span>
        </span>
        <Button size="icon-xs" variant="ghost" aria-label="Deselect the cliff" onclick={() => setSelectedCliff(undefined)}>
          <span class="icon-[lucide--x] size-3.5"></span>
        </Button>
      </div>
      {#if appState.osmUser.loggedIn}
        {#if attachedSectorName}
          <Button size="sm" variant="outline" class="mt-1 w-full" onclick={detachFromSectors}>
            <span aria-hidden="true" class="icon-[lucide--link-broken] size-4 shrink-0"></span>
            Remove from {attachedSectorName}
          </Button>
        {/if}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props })}
              <Button {...props} size="sm" class="mt-1 w-full">
                <span aria-hidden="true" class="icon-[lucide--folder-input] size-4 shrink-0"></span>
                Move to sector...
              </Button>
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end" class="max-h-64 overflow-y-auto">
            {#each sectorOptions as sector (sector.slug)}
              <DropdownMenu.Item onclick={() => moveToSector(sector.slug)}>{sector.name}</DropdownMenu.Item>
            {/each}
            {#if sectorOptions.length === 0}
              <DropdownMenu.Item disabled>No sector relations in this place</DropdownMenu.Item>
            {/if}
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      {:else}
        <Button size="sm" class="mt-1 w-full" onclick={() => loginPrompt.open("osm")}>
          <span aria-hidden="true" class="icon-[lucide--log-in] size-4 shrink-0"></span>
          Log in with OpenStreetMap
        </Button>
      {/if}
    </div>
  {/if}
  {#if selection.size > 0}
    <Sidebar.Footer class="border-t bg-sidebar p-2">
      <div class="flex items-center justify-between gap-2 text-xs">
        <span class="font-medium">{selection.size} selected</span>
        <Button size="xs" variant="ghost" onclick={() => selection.clear()}>
          <span class="icon-[lucide--x] shrink-0 size-4"></span>
          Clear
        </Button>
      </div>
      {#if appState.osmUser.loggedIn}
        <div class="flex gap-1">
          <Button size="sm" class="flex-1" onclick={() => (bulkDialog = "new-sector")}>
            <span class="icon-[lucide--folder-plus] shrink-0 size-4"></span>
            Move to new sector
          </Button>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button {...props} size="sm" variant="outline" aria-label="Bulk actions">
                  <span class="icon-[lucide--more-horizontal] shrink-0 size-4"></span>
                </Button>
              {/snippet}
            </DropdownMenu.Trigger>
            <!-- Same options as the desktop multi-select context menu (issue #578) -->
            <DropdownMenu.Content align="end">
              <DropdownMenu.Item onclick={() => (bulkDialog = "move-folder")}>Move to folder...</DropdownMenu.Item>
              <DropdownMenu.Item onclick={() => (bulkDialog = "new-sector")}>Move to new sector...</DropdownMenu.Item>
              <DropdownMenu.Item onclick={() => (bulkDialog = "suggest-sectors")}>Suggest sectors...</DropdownMenu.Item>
              <DropdownMenu.Separator />
              <DropdownMenu.Sub>
                <DropdownMenu.SubTrigger>Change grading system</DropdownMenu.SubTrigger>
                <DropdownMenu.SubContent>
                  {#each CONVERTIBLE_SCALES as scale (scale.id)}
                    <DropdownMenu.Item onclick={() => appState.bulkChangeGradingScale(selection.slugs, scale.id)}>
                      {scale.name} ({scale.id})
                    </DropdownMenu.Item>
                  {/each}
                </DropdownMenu.SubContent>
              </DropdownMenu.Sub>
              <DropdownMenu.Sub>
                <DropdownMenu.SubTrigger>Change climbing type</DropdownMenu.SubTrigger>
                <DropdownMenu.SubContent>
                  {#each styleOptions as [key, label] (key)}
                    <DropdownMenu.Item onclick={() => appState.bulkSetClimbingType(selection.slugs, key)}>
                      {label}
                    </DropdownMenu.Item>
                  {/each}
                </DropdownMenu.SubContent>
              </DropdownMenu.Sub>
              <DropdownMenu.Separator />
              <DropdownMenu.Item variant="destructive" onclick={() => (bulkDialog = "delete")}>
                Delete selected...
              </DropdownMenu.Item>
              {#if atproto.configured}
                <DropdownMenu.Item onclick={() => (bulkDialog = "add-ticks")}>Add logs...</DropdownMenu.Item>
                <DropdownMenu.Item onclick={() => (bulkDialog = "bookmark")}>Bookmark...</DropdownMenu.Item>
              {/if}
              <DropdownMenu.Separator />
              <DropdownMenu.Item onclick={() => selection.clear()}>Clear selection</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        </div>
      {:else if atproto.configured}
        <Button size="sm" class="w-full" onclick={() => (bulkDialog = "add-ticks")}>Add logs...</Button>
      {:else}
        <Button size="sm" class="w-full" onclick={() => loginPrompt.open("osm")}>
          <span class="icon-[lucide--log-in] size-4 shrink-0"></span>
          Log in with OpenStreetMap
        </Button>
      {/if}
    </Sidebar.Footer>
  {/if}
  <SidebarStatus />
  <Sidebar.Rail class="translate-x-0" />
</Sidebar.Root>

{#if !sidebar.isMobile && sidebarChartPreview.item && sidebarChartPreview.slug}
  <div
    role="region"
    aria-label="Place chart preview"
    class="fixed z-50 w-80 overflow-y-auto rounded-lg border bg-popover p-3 shadow-lg"
    style:left="{sidebarChartPreview.left}px"
    style:top="{sidebarChartPreview.top}px"
    style:max-height="calc(100vh - {sidebarChartPreview.top}px - 1rem)"
    onmouseenter={() => sidebarChartPreview.keepOpen()}
    onmouseleave={() => sidebarChartPreview.scheduleClose()}
  >
    {#if getLocalizedName(sidebarChartPreview.item.feature)}
      <p class="truncate text-sm font-semibold">
        {getLocalizedName(sidebarChartPreview.item.feature) ?? sidebarChartPreview.slug}
      </p>
    {/if}
    {#await import("#lib/components/sector-stats.svelte")}
      <span class="text-xs text-muted-foreground">Loading charts…</span>
    {:then { default: SectorStats }}
      <SectorStats slug={sidebarChartPreview.slug} compact />
    {/await}
  </div>
{/if}

<SidebarBulkDialogs bind:dialog={bulkDialog} {selection} />
<SearchDialog bind:open={searchState.optionsOpen} onShowResults={showResults} />
