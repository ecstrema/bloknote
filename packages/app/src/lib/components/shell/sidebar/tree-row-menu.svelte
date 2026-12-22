<script lang="ts">
  import * as DropdownMenu from "#components/ui/dropdown-menu/index.js";
  import * as Sidebar from "#components/ui/sidebar/index.js";
  import { getAppState } from "#lib/data/app-state.js";
  import { featureToType } from "#lib/data/parse/data.js";
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { addRouteFromSidebar, getItemUrl } from "./utils";
  import type { SidebarTreeRow } from "./tree-rows.svelte.js";

  /**
   * The "…" menu of the folder rows (issue #714): one instance for the whole tree, fixed to the
   * viewport by the sidebar so it always sits at the right of the sidebar — not at the right of
   * the tree container, which drifts left with the unindent — outside of the translated tree.
   */
  let {
    row,
    top,
    left,
    open = $bindable(false),
  }: { row: SidebarTreeRow; top: number; left: number; open?: boolean } = $props();

  const appState = getAppState();
  const item = $derived(row.item);
  const itemType = $derived(featureToType(item.feature));
  const isCrag = $derived(item.feature.type !== "geographic" && item.feature.tags?.climbing === "crag");
  const isLeafRegion = $derived(
    itemType === "geographic" &&
      !Object.values(item.children ?? {}).some((child) => child.feature.type === "geographic"),
  );

  function addArea() {
    const newSlug = appState.createArea(item, row.slug, undefined, "area");
    const feature = item.children?.[newSlug]?.feature;
    if (feature && feature.type !== "geographic") {
      void goto(getItemUrl(row.slug, feature), { state: page.state, shallow: true, replace: true });
    }
  }
</script>

<DropdownMenu.Root bind:open>
  <DropdownMenu.Trigger>
    {#snippet child({ props })}
      <!-- Fixed to the viewport: top follows the hovered row, left pins the dots at the right of
           the sidebar whatever the tree scroll (right: auto overrides the MenuAction right-1) -->
      <Sidebar.MenuAction {...props} class="z-10 bg-sidebar fixed" style="top: {top + 2}px; left: {left}px; right: auto">
        <span class="icon-[lucide--ellipsis] shrink-0 size-4"></span>
      </Sidebar.MenuAction>
    {/snippet}
  </DropdownMenu.Trigger>
  <DropdownMenu.Content side="right" align="start">
    {#if appState.osmUser.loggedIn && (itemType === "area" || isLeafRegion)}
      {#if item.feature.type !== "geographic" && !isCrag}
        <DropdownMenu.Item onclick={addArea}>Add sector</DropdownMenu.Item>
      {/if}
      {#if isLeafRegion}
        <!-- No crag choice (issue #571): areas holding only routes become crags
             automatically, so every new place starts as a plain area -->
        <DropdownMenu.Item onclick={addArea}>Add area</DropdownMenu.Item>
      {/if}
      {#if itemType === "area"}
        <DropdownMenu.Item onclick={() => addRouteFromSidebar(appState, item, row.slug)}>Add route</DropdownMenu.Item>
      {/if}
      <DropdownMenu.Separator />
    {/if}
    <DropdownMenu.Item onclick={() => appState.deleteNodes([row.slug])}>
      Delete {isCrag ? "crag" : "area"}
    </DropdownMenu.Item>
  </DropdownMenu.Content>
</DropdownMenu.Root>
