<script lang="ts">
  import { SvelteSet } from "svelte/reactivity";
  import { Button } from "#components/ui/button/index.js";
  import {
    allBranchIds,
    flattenDemoTree,
    INDENT_STEP_PX,
    ROW_HEIGHT,
    type DemoNode,
    type DemoRow,
  } from "./tree.js";

  let {
    tree,
    auto = $bindable(true),
    height = 208,
    width,
    toggleable = false,
    status = true,
    /** Shared scroll position: two viewports bound to the same state scroll together */
    scrollTop = $bindable(0),
  }: {
    /** The demo tree, top level rows at depth 0 */
    tree: DemoNode[];
    /** Whether the offset adapts to the shallowest visible row (the real behavior) */
    auto?: boolean;
    height?: number;
    width?: number;
    toggleable?: boolean;
    status?: boolean;
    scrollTop?: number;
  } = $props();

  // One open set per demo instance, started fully expanded: every viewport folds independently.
  // The tree prop never changes for a given demo, the initial value is intentional.
  // svelte-ignore state_referenced_locally
  const open = new SvelteSet<string>(allBranchIds(tree));

  const rows = $derived(flattenDemoTree(tree, open));

  let scroller = $state<HTMLElement | null>(null);
  // Synced scrolling: when the shared position changes from outside (the other viewport of the
  // side-by-side demo), apply it here. Own scrolls already update the prop in the scroll handler,
  // so this only fires for positions coming from the sibling.
  $effect(() => {
    if (scroller && scroller.scrollTop !== scrollTop) scroller.scrollTop = scrollTop;
  });

  /** Ancestors of a row, in display order from the root */
  function ancestorsOf(row: DemoRow): DemoRow[] {
    const chain: DemoRow[] = [];
    let parentId = row.parentId;
    while (parentId) {
      const parent = rows.find((candidate) => candidate.id === parentId);
      if (!parent) break;
      chain.unshift(parent);
      parentId = parent.parentId;
    }
    return chain;
  }

  // The real sidebar checks which rows intersect the scroll viewport; the fixed row height turns
  // that into simple arithmetic here.
  const minDepth = $derived.by(() => {
    let min = Infinity;
    const start = Math.floor(scrollTop / ROW_HEIGHT);
    const end = Math.ceil((scrollTop + height) / ROW_HEIGHT);
    for (const row of rows.slice(start, end)) {
      if (row.depth < min) min = row.depth;
    }
    return min;
  });

  /** Like the real sidebar: the offset is the shallowest visible depth × the indent step. No
   * pinned stack takes space, so nothing else has to be accounted for. */
  const unindentPx = $derived(
    auto && Number.isFinite(minDepth) ? Math.max(0, minDepth * INDENT_STEP_PX) : 0,
  );

  /** The path to the last hidden item — the parent of the shallowest visible row, the deepest
   * parent of everything on screen — shown above the list while it is unindented */
  const pathSegments = $derived.by(() => {
    if (unindentPx === 0) return undefined;
    const shallow = rows.slice(Math.floor(scrollTop / ROW_HEIGHT)).find((row) => row.depth === minDepth);
    if (!shallow) return undefined;
    // The path replaces the context that scrolled away: the shallowest visible row itself is
    // still on screen, so the path ends at its parent, never at the row
    const segments = ancestorsOf(shallow).map((row) => row.name);
    return segments.length > 0 ? segments : undefined;
  });
</script>

{#snippet foldChevron(row: DemoRow)}
  <button
    type="button"
    class="flex size-4 shrink-0 items-center justify-center rounded hover:bg-accent"
    aria-label={open.has(row.id) ? `Fold ${row.name}` : `Unfold ${row.name}`}
    onclick={() => (open.has(row.id) ? open.delete(row.id) : open.add(row.id))}
  >
    <span
      class="icon-[lucide--chevron-right] size-3 text-muted-foreground transition-transform {open.has(row.id) ? 'rotate-90' : ''}"
    ></span>
  </button>
{/snippet}

<!-- @wc-ignore -->
<div class="not-prose relative rounded-lg border bg-sidebar" style:width={width ? `${width}px` : undefined}>
  {#if pathSegments}
    <!-- The path floats above the list (absolutely positioned over it, like it pins over the
         scrolled-away rows in the real sidebar): its appearance never changes the height of the
         example, which would make the side-by-side cards jump while scrolling -->
    <div
      class="absolute inset-x-0 top-0 z-10 flex flex-wrap items-center gap-x-1 rounded-t-lg border-b bg-sidebar px-3 py-1.5 text-xs leading-4 text-muted-foreground"
    >
      {#each pathSegments as segment, index (index)}
        {#if index > 0}<span aria-hidden="true">›</span>{/if}
        <span class="truncate">{segment}</span>
      {/each}
    </div>
  {/if}
  <div
    bind:this={scroller}
    class="overflow-x-hidden overflow-y-auto"
    style:height="{height}px"
    onscroll={(event) => (scrollTop = (event.currentTarget as HTMLElement).scrollTop)}
  >
    <!-- Same layout as the real sidebar: the shifted container has no width of its own, so the
         negative margin grows it by the offset and the deep rows really gain that room (their
         truncation point moves right) — a translateX would only shift the box. And like
         Sidebar.MenuButton, every row reserves a badge slot on the right (pr-7), so the ellipsis
         of a truncated name stays inside the visible area instead of being clipped away. -->
    <div class="transition-[margin-left] duration-200 ease-out" style:margin-left="-{unindentPx}px">
      {#each rows as row (row.id)}
        <div
          class="relative flex items-center gap-1 pr-7 pl-1.5"
          style:height="{ROW_HEIGHT}px"
          style:padding-left="{row.depth * INDENT_STEP_PX}px"
          data-tree-depth={row.depth}
        >
          <!-- One guide line per ancestor level, exactly like the real sidebar rows -->
          {#each Array(row.depth) as _, level (level)}
            <span
              aria-hidden="true"
              class="absolute top-0 bottom-0 w-px bg-sidebar-border"
              style:left="{level * INDENT_STEP_PX + 10}px"
            ></span>
          {/each}
          {#if row.route}
            <span class="size-4 shrink-0"></span>
          {:else}
            {@render foldChevron(row)}
          {/if}
          <span class="truncate {row.route ? 'text-muted-foreground' : ''}">{row.name}</span>
        </div>
      {/each}
    </div>
  </div>
  {#if status || toggleable}
    <div class="flex items-center gap-2 border-t px-3 py-1.5 text-xs text-muted-foreground">
      {#if status}
        <span class="truncate">
          {Number.isFinite(minDepth) ? `depth ${minDepth}` : "No rows"} → offset {unindentPx}px
        </span>
      {/if}
      {#if toggleable}
        <Button class="ms-auto" size="xs" variant={auto ? "default" : "outline"} onclick={() => (auto = !auto)}>
          Auto offset: {auto ? "on" : "off"}
        </Button>
      {/if}
    </div>
  {/if}
</div>
