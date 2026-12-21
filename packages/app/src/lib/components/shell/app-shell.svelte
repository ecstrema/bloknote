<script lang="ts">
  /**
   * The application shell (issue #497): the sidebar and the header, shared by the map pages and
   * the settings/docs/diagnostics/grade-comparison/explore pages. The map pages show the place
   * tree and the breadcrumbs; the other ones show the sections sidebar and the section name.
   */
  import type { Snippet } from "svelte";
  import type { WithChildren } from "bits-ui";
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { afterNavigate, goto } from "$app/navigation";
  import { resolve } from "$app/paths";

  import AppSidebar from "#components/shell/sidebar/app-sidebar.svelte";
  import AppSectionsSidebar from "#components/shell/sidebar/app-sections-sidebar.svelte";
  import AppTopNavigation from "#lib/components/shell/app-top-navigation.svelte";
  import { Separator } from "#components/ui/separator/index.js";
  import { Button } from "#components/ui/button/index.js";
  import * as Sidebar from "#components/ui/sidebar/index.js";
  import ProfileButton from "#components/shell/app-settings-menu.svelte";
  import Head from "#components/shell/head.svelte";
  import BloknoteLogo from "#components/bloknote-logo.svelte";
  import UndoControls from "#components/shell/undo-controls.svelte";
  import OfflineIndicator from "#components/shell/offline-indicator.svelte";
  import { searchState } from "#components/shell/sidebar/search-state.svelte.js";
  import KeyboardShortcuts from "#components/shell/keyboard-shortcuts.svelte";
  import { pageTitle } from "#lib/page-title.js";
  import { DOC_SECTIONS } from "#lib/data/docs-sections.js";
import { BLOG_POSTS } from "#lib/data/blog.js";

  const { children }: WithChildren = $props();

  // Route id is null when a world page renders its error (a deleted place, issue #538): match the
  // tree sidebar by path, so the 404 page keeps the same shell as the map pages
  const world = $derived(
    page.route?.id === "/world/[...slug]" ||
      page.url.pathname.startsWith(`${resolve("/world/[...slug]", { slug: "" })}/`),
  );

  /** The name of the current section or docs page, shown in the header (issue #497) */
  const sectionName = $derived.by(() => {
    const id = page.route?.id ?? "";
    if (id === "/settings/logbook") return "Logbook";
    if (id === "/settings/lists") return "Lists";
    if (id === "/settings") return "Settings";
    if (id === "/about") return "About";
    if (id === "/docs/[section]") {
      const section = DOC_SECTIONS.find((s) => s.id === (page.params as { section?: string }).section);
      return section ? `Docs · ${section.title}` : "Docs";
    }
    if (id === "/blog") return "Blog";
    if (id === "/blog/[post]") {
      const post = BLOG_POSTS.find((p) => p.slug === (page.params as { post?: string }).post);
      return post ? `Blog · ${post.title}` : "Blog";
    }
    if (id === "/changelog") return "About · Changelog";
    if (id.startsWith("/diagnostics")) return "Diagnostics";
    if (id.startsWith("/grade-comparison")) return "Grade comparison";
    if (id === "/explore") return "Explore";
    return "Bloknote";
  });

  // The back arrow returns to wherever the user was before entering the settings (issue #500):
  // the last page visited outside of the settings is remembered, so the back button always goes
  // there instead of walking back through the settings history. It sits in the top bar (issue
  // #501), where it cannot be mistaken for the button closing the sidebar.
  import { getSettingsReturnPath, storeSettingsReturnPath } from "#lib/data/settings-return.js";
  let hasPreviousPage = $state(false);
  onMount(() => {
    hasPreviousPage = window.history.length > 1;
  });
  afterNavigate((navigation) => {
    const from = navigation.from?.url;
    if (from && !from.pathname.startsWith(resolve("/settings"))) {
      storeSettingsReturnPath(from.pathname + from.search);
    }
  });
  function goBack() {
    void goto(getSettingsReturnPath() ?? resolve("world"));
  }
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
    <header class="flex h-12 shrink-0 items-center gap-2 border-b px-3 max-w-screen overflow-auto no-scrollbar">
      <Sidebar.Trigger class="-ms-1" />
      <a href={resolve("/")} aria-label="Go back to the home page" title="Go back to the home page" class="shrink-0">
        <BloknoteLogo class="size-5" />
      </a>
      <Separator orientation="vertical" class="me-1 data-[orientation=vertical]:h-4" />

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
      {/if}
      <UndoControls />
      <OfflineIndicator />
      {#if !world && hasPreviousPage}
        <Button
          variant="ghost"
          size="icon-sm"
          class="-me-1"
          aria-label="Go back"
          title="Go back"
          onclick={goBack}
        >
          <span class="icon-[lucide--arrow-left] shrink-0 size-4"></span>
        </Button>
      {/if}
      {#if world}
        <ProfileButton />
      {/if}
    </header>

    <div class="flex flex-1 flex-col gap-3 p-3">
      {@render children?.()}
    </div>
  </Sidebar.Inset>
</Sidebar.Provider>
