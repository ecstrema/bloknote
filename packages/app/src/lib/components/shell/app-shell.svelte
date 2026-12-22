<script lang="ts">
  /**
   * The application shell (issue #497): the sidebar and the header, shared by the map pages and
   * the settings/diagnostics/grade-comparison/explore pages. The map pages show the place
   * tree and the breadcrumbs; the other ones show the sections sidebar and the section name.
   */
  import type { Snippet } from "svelte";
  import type { WithChildren } from "bits-ui";
  import { page } from "$app/state";
  import { browser } from "$app/env";
  import { afterNavigate } from "$app/navigation";
  import { resolve } from "$app/paths";

  import AppSidebar from "#components/shell/sidebar/app-sidebar.svelte";
  import AppSectionsSidebar from "#components/shell/sidebar/app-sections-sidebar.svelte";
  import AppTopNavigation from "#lib/components/shell/app-top-navigation.svelte";
  import * as Sidebar from "#components/ui/sidebar/index.js";
  import ProfileButton from "#components/shell/app-settings-menu.svelte";
  import Head from "#components/shell/head.svelte";
  import UndoControls from "#components/shell/undo-controls.svelte";
  import OfflineIndicator from "#components/shell/offline-indicator.svelte";
  import { searchState } from "#components/shell/sidebar/search-state.svelte.js";
  import KeyboardShortcuts from "#components/shell/keyboard-shortcuts.svelte";
  import { pageTitle } from "#lib/page-title.js";
  import LogbookSearch from "../../../routes/settings/logbook/logbook-search.svelte";
  import { readLogbookFilterFromParams } from "../../../routes/settings/logbook/logbook-filter.js";
  import { BLOG_POSTS } from "#lib/data/blog.js";

  const { children }: WithChildren = $props();

  // Route id is null when a world page renders its error (a deleted place, issue #538): match the
  // tree sidebar by path, so the 404 page keeps the same shell as the map pages
  const world = $derived(
    page.route?.id === "/world/[...slug]" ||
      page.url.pathname.startsWith(`${resolve("/world/[...slug]", { slug: "" })}/`),
  );

  /** The name of the current section, shown in the header (issue #497) */
  const sectionName = $derived.by(() => {
    const id = page.route?.id ?? "";
    if (id === "/settings/logbook") return "Logbook";
    if (id === "/settings/lists") return "Lists";
    if (id === "/settings") return "Settings";
    if (id === "/about") return "About";
    if (id === "/blog") return "Blog";
    if (id === "/blog/[post]") {
      const post = BLOG_POSTS.find((p) => p.slug === (page.params as { post?: string }).post);
      return post ? `Blog · ${post.title}` : "Blog";
    }
    if (id === "/changelog") return "About · Changelog";
    if (id.startsWith("/diagnostics")) return "Diagnostics";
    if (id.startsWith("/grade-comparison")) return "Grade translator";
    if (id === "/explore") return "Explore";
    return "Bloknote";
  });

  // The return path is stored when leaving the map pages, so the sidebar's "Back to the map"
  // entry always goes to the last visited world page (issue #675)
  import { storeSettingsReturnPath } from "#lib/data/settings-return.js";
  afterNavigate((navigation) => {
    const from = navigation.from?.url;
    if (from && !from.pathname.startsWith(resolve("/settings"))) {
      storeSettingsReturnPath(from.pathname + from.search);
    }
  });

  // The active logbook filter shows as a pill in the top sticky bar, like the world search
  // indicator (issue #747). The URL stays the single source of truth; the params cannot be read
  // while prerendering.
  const logbookPage = $derived(browser && page.route?.id === "/settings/logbook");
  const logbookFilter = $derived(
    logbookPage ? readLogbookFilterFromParams((page.shallow?.url ?? page.url).searchParams) : undefined,
  );
</script>

<svelte:head>
  {#if !world}
    <title>{pageTitle(`${sectionName} | Bloknote`)}</title>
  {/if}
</svelte:head>

<Head />
<Sidebar.Provider>
  <KeyboardShortcuts />
  {#if world}
    <AppSidebar />
  {:else}
    <AppSectionsSidebar />
  {/if}

  <Sidebar.Inset class="min-w-0">
    <!-- Sticky: the header stays reachable while scrolling, on mobile above all (issue #737) -->
    <header
      class="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b bg-background px-3 max-w-screen overflow-auto no-scrollbar"
    >
      <Sidebar.Trigger class="-ms-1" />

      {#if world}
        <AppTopNavigation />
      {:else}
        <span class="text-sm font-semibold">{sectionName}</span>
      {/if}
      <div class="grow"></div>
      {#if world && searchState.active}
        <!-- The single search indicator (issue #431): a simple pill (issue #694), opening the
             search settings when clicked, with an x on the right that lights up on hover and
             clears the search -->
        <div
          class="flex h-8 shrink-0 items-center gap-1 rounded-full bg-secondary pr-1 pl-2.5 text-sm text-secondary-foreground"
        >
          <button
            type="button"
            class="flex min-w-0 items-center gap-1.5"
            title="Open the search settings"
            onclick={() => (searchState.optionsOpen = true)}
          >
            <span class="icon-[lucide--search] shrink-0 size-4 text-amber-500"></span>
            <span class="max-w-48 truncate">
              {searchState.filters.text.trim() || `${searchState.result?.matches.size ?? 0} results`}</span
            >
          </button>
          <button
            type="button"
            class="shrink-0 rounded-full p-1 transition-colors hover:bg-secondary/80"
            title="Clear the active search"
            aria-label="Clear the active search"
            onclick={() => searchState.clear()}
          >
            <span class="icon-[lucide--x] shrink-0 size-3.5"></span>
          </button>
        </div>
      {:else if logbookPage}
        <!-- The logbook search in the top sticky bar (issue #752): a quick text search over the
             logs, and the active filter pill / advanced search button opening the shared filter
             dialog (issue #757) -->
        <LogbookSearch filter={logbookFilter} />
      {/if}
      <UndoControls />
      <OfflineIndicator />
      {#if world}
        <ProfileButton />
      {/if}
    </header>

    <div class="flex flex-1 flex-col gap-3 p-3">
      {@render children?.()}
    </div>
  </Sidebar.Inset>
</Sidebar.Provider>
