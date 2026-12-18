<script lang="ts">
  import { resolve } from "$app/paths";
  import * as Sidebar from "#components/ui/sidebar/index.js";
  import { useSidebar } from "#components/ui/sidebar/index.js";
  import * as DropdownMenu from "#components/ui/dropdown-menu/index.js";
  import type { DataTree } from "#lib/types.js";

  import { featureToType } from "#lib/data/parse/data.js";
  import { getLocalizedName } from "#lib/data/parse/localized-name.js";
  import HolyGrade from "#components/grade/holy-grade.svelte";
  import { getGrade, isIceRoute, isProjectRoute, isTradRoute } from "@bloknote/osm-climbing";
  import TradCamIcon from "#components/trad-cam-icon.svelte";
  import type { OsmFeature } from "osm-api";
  import clsx from "clsx";
  import { getAppState } from "#lib/data/app-state.js";
  import {
    addRouteFromSidebar,
    canDropSidebarInto,
    canDropSidebarOrder,
    clearSidebarDropPosition,
    dropSidebarChild,
    endSidebarDrag,
    getItemUrl,
    getBrowserUrl,
    getSidebarDraggedSlugs,
    getSidebarDropPosition,
    setSidebarDropPosition,
    startSidebarDrag,
    type ReorderableType,
    type SidebarDropPosition,
  } from "./utils";
  import { getParentSlug } from "#lib/helpers/slug.js";
  import { afterNavigate, goto } from "$app/navigation";
  import { navigating, page } from "$app/state";
  import { getSidebarSelection, sidebarEditMode } from "./selection.svelte";
  import { sidebarChartPreview } from "./chart-preview.svelte.js";
  import {
    INDENT_STEP_PX,
    isTreeBranch,
    sidebarOpenNodes,
    toggleSidebarNode,
    type SidebarTreeRow,
  } from "./tree-rows.svelte.js";

  /** One already-positioned row of the windowed tree (issue #529): no children of its own, the
   * flat row list is computed by the sidebar from the shared open set */
  let { row }: { row: SidebarTreeRow } = $props();
  const slug = $derived(row.slug);
  const item = $derived(row.item);
  const treeDepth = $derived(row.depth);

  const appState = getAppState();
  const sidebar = useSidebar();
  const selection = getSidebarSelection();

  const breadcrumbSlugs = $derived(appState.breadcrumbs.slugs);

  const isCurrentPage = $derived(
    (page.params.slug ?? "") === slug ||
      (item.feature.type !== "geographic" &&
        getBrowserUrl().searchParams.get("id") === `${item.feature.type}-${item.feature.id}`),
  );
  // Check if this specific node is part of the active path being viewed
  const isActivePath = $derived(isCurrentPage || breadcrumbSlugs.some((s) => s === slug));

  // Open state lives in the shared set (issue #529): the row list is computed from it, so this
  // row can unmount with the scroll viewport without losing which folders are open
  const open = $derived(sidebarOpenNodes.has(slug));

  const link = $derived.by(() => {
    return resolve("/world/[...slug]", { slug });
  });
  const name = $derived(getLocalizedName(item.feature));

  const itemType = $derived(featureToType(item.feature));
  const isLeafRegion = $derived(
    itemType === "geographic" &&
      !Object.values(item.children ?? {}).some((child) => child.feature.type === "geographic"),
  );
  const reorderType = $derived<ReorderableType | undefined>(
    itemType === "route" ? "route" : itemType === "area" ? "area" : undefined,
  );
  // HTML5 drag & drop does not work with touch: on mobile it only hijacks the scroll gesture
  // and long-press, so reordering stays a desktop affordance
  const canDrag = $derived(
    !sidebar.isMobile && itemType !== "geographic" && (!!reorderType || !!appState.osmUser.loggedIn),
  );
  const parentSlug = $derived(getParentSlug(slug) ?? "");
  const dropPosition = $derived(getSidebarDropPosition(slug));

  let ref = $state<HTMLElement | null>(null);

  // The action menu is costly to mount for every node, so it only exists once the node is hovered or focused.
  let interacted = $state(false);
  let expandTimer: ReturnType<typeof setTimeout> | undefined;

  function clearExpandTimer() {
    if (expandTimer) {
      clearTimeout(expandTimer);
      expandTimer = undefined;
    }
  }

  function onDragStart(event: DragEvent) {
    if (!canDrag) {
      event.preventDefault();
      return;
    }
    const draggedSlugs = selection?.has(slug) && selection.size > 1 ? selection.slugs : [slug];
    startSidebarDrag(parentSlug, reorderType, draggedSlugs);
    event.dataTransfer?.setData("text/plain", draggedSlugs.join("\n"));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  }

  function onDragOver(event: DragEvent) {
    const canOrder = !!reorderType && canDropSidebarOrder(parentSlug, reorderType, slug);
    const canInto = canDropSidebarInto(slug, itemType, !!appState.osmUser.loggedIn);
    if (!canOrder && !canInto) return;

    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";

    const target = event.currentTarget as HTMLElement;
    const bounds = target.getBoundingClientRect();
    const ratio = bounds.height > 0 ? (event.clientY - bounds.top) / bounds.height : 0.5;

    let position: SidebarDropPosition;
    if (canOrder && canInto) {
      position = ratio < 0.25 ? "before" : ratio > 0.75 ? "after" : "into";
    } else if (canInto) {
      position = "into";
    } else {
      position = ratio >= 0.5 ? "after" : "before";
    }
    setSidebarDropPosition(slug, position);

    if (position === "into" && isTreeBranch(item) && !open && !expandTimer) {
      expandTimer = setTimeout(() => {
        expandTimer = undefined;
        sidebarOpenNodes.add(slug);
      }, 500);
    } else if (position !== "into") {
      clearExpandTimer();
    }
  }

  function onDragLeave(event: DragEvent) {
    const target = event.currentTarget as HTMLElement;
    const relatedTarget = event.relatedTarget as Node | null;
    if (relatedTarget && target.contains(relatedTarget)) return;
    clearExpandTimer();
    clearSidebarDropPosition(slug);
  }
  async function onDrop(event: DragEvent) {
    clearExpandTimer();
    const position = getSidebarDropPosition(slug);
    const draggedSlugs = getSidebarDraggedSlugs();
    if (!position || draggedSlugs.length === 0) {
      endSidebarDrag();
      return;
    }

    if (position === "into" && canDropSidebarInto(slug, itemType, !!appState.osmUser.loggedIn)) {
      event.preventDefault();
      endSidebarDrag();
      const wasCurrentMoved = draggedSlugs.includes(page.params.slug ?? "");
      await appState.fetchChildren(slug);
      const movedSlugs = appState.moveItemsToParent(draggedSlugs, slug);
      if (movedSlugs.length > 0) {
        sidebarOpenNodes.add(slug);
        if (draggedSlugs.some((s) => selection?.has(s))) {
          selection?.clear();
        }
        if (wasCurrentMoved) {
          const movedNode = appState.tree.getReactiveNode(movedSlugs[0]!);
          if (movedNode && movedNode.feature.type !== "geographic") {
            void goto(getItemUrl(slug, movedNode.feature), { state: page.state, shallow: true, replace: true });
          }
        }
      }
      return;
    }

    if (
      reorderType &&
      (position === "before" || position === "after") &&
      canDropSidebarOrder(parentSlug, reorderType, slug)
    ) {
      event.preventDefault();
      const parent = appState.tree.getReactiveNode(parentSlug);
      if (parent) {
        const orderedSlugs = dropSidebarChild(parent, parentSlug, reorderType, slug, position === "after");
        if (orderedSlugs && parent.feature.type === "relation") {
          appState.reorderRelationChildren(parentSlug, reorderType, orderedSlugs);
        }
      }
    }
    endSidebarDrag();
  }

  function onDragEnd() {
    clearExpandTimer();
    endSidebarDrag();
  }

  function handleItemClick(event: MouseEvent) {
    if (!selection) return;
    if (itemType === "geographic") {
      if (!event.ctrlKey && !event.metaKey && !event.shiftKey) {
        selection.clear();
        selection.setAnchor(undefined);
        // Not a link: navigate explicitly, or fold the current folder (issue #81)
        event.preventDefault();
        if (isCurrentPage) toggleSidebarNode(slug);
        else {
          // A leaf-looking item leads to a page: the tree has nothing more to show under it,
          // so the mobile sidebar closes like it does for routes (issue #655)
          if (sidebar.isMobile && Object.keys(item.children ?? {}).length === 0) sidebar.setOpenMobile(false);
          void goto(link, { state: page.state });
        }
      }
      return;
    }

    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      event.stopPropagation();
      selection.toggle(slug);
    } else if (event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      selection.selectRange(slug);
    } else if (sidebarEditMode.enabled) {
      // iOS-style edit mode: tapping selects the row for the bulk actions instead of navigating
      // (issue #465)
      event.preventDefault();
      event.stopPropagation();
      selection.toggle(slug);
    } else {
      selection.clear();
      selection.setAnchor(slug);
      if (itemType === "route" || itemType === "gym") {
        if (sidebar.isMobile) sidebar.setOpenMobile(false);
      } else {
        event.preventDefault();
        // Clicking the current folder folds it; clicking another one navigates, and the
        // navigation opens the folder through the shared open set (issue #529)
        if (isCurrentPage) toggleSidebarNode(slug);
        else {
          // An item without children is a dead end in the tree: the mobile sidebar closes
          // like it does for routes and gyms (issue #655)
          if (sidebar.isMobile && Object.keys(item.children ?? {}).length === 0) sidebar.setOpenMobile(false);
          void goto(link, { state: page.state });
        }
      }
    }
  }

  const isSelected = $derived(itemType !== "geographic" && (selection?.has(slug) ?? false));

  function onTreeToggle(event: Event) {
    const detail = (event as CustomEvent<{ open?: boolean }>).detail;
    if (detail?.open) sidebarOpenNodes.add(slug);
    else sidebarOpenNodes.delete(slug);
  }

  $effect(() => {
    if (!ref || !isTreeBranch(item)) return;
    const el = ref;
    el.addEventListener("bloknote:tree-toggle", onTreeToggle);
    return () => el.removeEventListener("bloknote:tree-toggle", onTreeToggle);
  });
  function addRoute() {
    addRouteFromSidebar(appState, item, slug);
  }

  async function addArea(climbing: "area" | "crag" = "area") {
    const newSlug = appState.createArea(item, slug, undefined, climbing);
    const feature = item.children?.[newSlug]?.feature;
    if (feature && feature.type !== "geographic") {
      void goto(getItemUrl(slug, feature), { state: page.state, shallow: true, replace: true });
    }
  }

  let renaming = $state(false);
  let renameValue = $state("");
  let renameInput = $state<HTMLInputElement | null>(null);
  let blurTimer: ReturnType<typeof setTimeout> | undefined;
  let refocusAfterNavigation = false;

  function startRename() {
    // A dblclick inside the rename input bubbles up here; don't reset the value being edited
    if (renaming) return;
    if (item.feature.type === "geographic" || !appState.osmUser.loggedIn) return;
    renameValue = item.feature.tags?.name ?? "";
    renaming = true;
  }

  function commitRename() {
    if (!renaming) return;
    renaming = false;
    appState.setTag(slug, "name", renameValue.trim() || undefined);
  }

  function handleRenameBlur() {
    // The first click of the double click navigates, and SvelteKit resets focus once that
    // navigation settles, blurring the input right after it appeared. Keep editing and
    // refocus after the navigation instead of committing.
    if (navigating.to) {
      refocusAfterNavigation = true;
      return;
    }
    clearTimeout(blurTimer);
    blurTimer = setTimeout(commitRename, 150);
  }

  afterNavigate(() => {
    if (renaming && refocusAfterNavigation) {
      refocusAfterNavigation = false;
      renameInput?.focus({ preventScroll: true });
    }
  });

  function focusRenameInput(el: HTMLInputElement) {
    renameInput = el;
    el.focus({ preventScroll: true });
    el.select();
  }

  function stopInputClick(event: Event) {
    event.preventDefault();
    event.stopPropagation();
  }

  function stopInputMouseDown(event: Event) {
    // Only stop the node's own handlers: preventDefault would block selecting the text
    event.stopPropagation();
  }
</script>

{#snippet renameField()}
  <input
    use:focusRenameInput
    bind:value={renameValue}
    onkeydown={(e) => {
      if (e.key === "Enter") commitRename();
      else if (e.key === "Escape") renaming = false;
    }}
    onblur={handleRenameBlur}
    onclick={stopInputClick}
    onmousedown={stopInputMouseDown}
    ondblclick={stopInputClick}
    class="min-w-0 flex-1 rounded-sm border border-input bg-background px-1 py-0.5 text-sm outline-none"
  />
{/snippet}
<!-- One row of the windowed tree (issue #529): the indentation and the per-level guide lines
     reproduce what the nested MenuSub lists used to draw -->
<div
  bind:this={ref}
  class="group/menu-item relative flex h-6.5 w-full items-center"
  style:padding-left="{treeDepth * INDENT_STEP_PX}px"
  data-tree-slug={slug}
  data-tree-depth={treeDepth}
  data-tree-open={isTreeBranch(item) ? open : undefined}
>
  {#each Array(treeDepth) as _, level (level)}
    <span
      aria-hidden="true"
      class="absolute top-0 bottom-0 w-px bg-sidebar-border"
      style:left="{level * INDENT_STEP_PX + 10}px"
    ></span>
  {/each}
  {#if renaming}
    <div class="flex h-6.5 w-full items-center rounded-md px-1.5 py-1 text-left text-[13px]">
      {@render renameField()}
    </div>
  {:else if itemType === "route" || itemType === "gym"}
    <Sidebar.MenuButton
      isActive={isCurrentPage}
      data-sidebar-slug={slug}
      href={link}
      draggable={canDrag}
      onclick={handleItemClick}
      ondblclick={startRename}
      ondragstart={onDragStart}
      ondragover={onDragOver}
      ondragleave={onDragLeave}
      ondrop={onDrop}
      ondragend={onDragEnd}
      class={clsx(
        "data-[active=true]:bg-accent truncate w-full",
        isSelected && "bg-primary/15 text-primary ring-1 ring-inset ring-primary/40",
        dropPosition && "relative",
      )}
    >
      {#if dropPosition === "before"}
        <span class="pointer-events-none absolute inset-x-1 top-0 z-10 h-0.5 bg-primary" aria-hidden="true"></span>
      {:else if dropPosition === "after"}
        <span class="pointer-events-none absolute inset-x-1 bottom-0 z-10 h-0.5 bg-primary" aria-hidden="true"></span>
      {/if}
      {#if itemType === "route"}
        {@const routeTags = (item.feature as OsmFeature).tags || {}}
        {@const grade = getGrade(routeTags)}
        {#if grade}
          <HolyGrade class="text-xs font-semibold" grade={grade.v} />
        {:else if !isProjectRoute(routeTags)}
          <span class="icon-[lucide--circle-question-mark] shrink-0 size-4 text-destructive"></span>
        {/if}
        {#if isTradRoute(routeTags)}
          <TradCamIcon />
        {/if}
        {#if isIceRoute(routeTags)}
          <span
            aria-label="Ice / dry-tooling route"
            class="icon-[lucide--snowflake] shrink-0 size-3.5 shrink-0 text-cyan-500"
          ></span>
        {/if}
      {:else if itemType === "gym"}
        <span class="icon-[lucide--building] shrink-0 size-4"></span>
      {/if}
      <span class="truncate">{name || "No name"}</span>
    </Sidebar.MenuButton>
  {:else}
    <div
      role="presentation"
      class="relative w-full"
      onmouseenter={() => {
        interacted = true;
        if (!sidebar.isMobile && ref) sidebarChartPreview.show(item, slug, ref);
      }}
      onmouseleave={() => !sidebar.isMobile && sidebarChartPreview.scheduleClose()}
      onfocusin={() => (interacted = true)}
    >
      <Sidebar.MenuButton
        isActive={isCurrentPage}
        data-sidebar-slug={itemType !== "geographic" ? slug : undefined}
        data-tree-open={open}
        href={link}
        draggable={canDrag}
        onclick={handleItemClick}
        ondblclick={startRename}
        ondragstart={onDragStart}
        ondragover={onDragOver}
        ondragleave={onDragLeave}
        ondrop={onDrop}
        ondragend={onDragEnd}
        class={clsx(
          // Always reserve the badge / "more" menu slot so the name truncates before the
          // route count right away, instead of only once the menu action mounts on hover
          "pr-7",
          isSelected && "bg-primary/15 text-primary ring-1 ring-inset ring-primary/40",
          dropPosition === "into" && "bg-primary/15 ring-2 ring-inset ring-primary",
          dropPosition && "relative",
        )}
      >
        {#if dropPosition === "before"}
          <span class="pointer-events-none absolute inset-x-1 top-0 z-10 h-0.5 bg-primary" aria-hidden="true"></span>
        {:else if dropPosition === "after"}
          <span class="pointer-events-none absolute inset-x-1 bottom-0 z-10 h-0.5 bg-primary" aria-hidden="true"></span>
        {/if}
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
        <span
          class={clsx("icon-[lucide--chevron-right] shrink-0 size-4 transition-transform", open && "rotate-90")}
          onclick={(event) => {
            // Clicking the arrow folds/unfolds instead of navigating (issue #681)
            event.preventDefault();
            event.stopPropagation();
            toggleSidebarNode(slug);
          }}
        ></span>
        {#if itemType === "geographic"}
          <span class="icon-[lucide--earth] shrink-0 size-4"></span>
        {/if}

        <span class="truncate grow">{name || "No name"}</span>
      </Sidebar.MenuButton>

      {#if interacted || sidebar.isMobile}
        <!-- Always mounted on mobile: touch hover only registers on the first tap, which
             otherwise gets swallowed by the appearing menu instead of selecting (issue #457) -->
        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            onclick={(e) => {
              // Opening the menu must not also fold the node (issue #174)
              e.stopPropagation();
            }}
          >
            {#snippet child({ props })}
              <Sidebar.MenuAction showOnHover {...props}>
                <span class="icon-[lucide--ellipsis] shrink-0 size-4"></span>
              </Sidebar.MenuAction>
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content side="right" align="start">
            {#if appState.osmUser.loggedIn && (itemType === "area" || isLeafRegion)}
              {#if item.feature.type !== "geographic" && item.feature.tags?.climbing !== "crag"}
                <DropdownMenu.Item onclick={() => addArea()}>Add sector</DropdownMenu.Item>
              {/if}
              {#if isLeafRegion}
                <!-- No crag choice (issue #571): areas holding only routes become crags
                     automatically, so every new place starts as a plain area -->
                <DropdownMenu.Item onclick={() => addArea()}>Add area</DropdownMenu.Item>
              {/if}
              {#if itemType === "area"}
                <DropdownMenu.Item onclick={addRoute}>Add route</DropdownMenu.Item>
              {/if}
              <DropdownMenu.Separator />
            {/if}
            <DropdownMenu.Item onclick={() => appState.deleteNodes([slug])}>
              Delete {item.feature.type !== "geographic" && item.feature.tags?.climbing === "crag"
                ? "crag"
                : "area"}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      {/if}

    </div>
  {/if}
</div>

