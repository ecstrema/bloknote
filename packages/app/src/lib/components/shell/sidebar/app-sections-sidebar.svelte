<script lang="ts">
  /**
   * The shell sidebar for the non-map pages (issues #497, #499, #500, #613): the Logbook and
   * Settings entries, then the Grade comparison tool, then the Docs entry (its children only show
   * while browsing the docs), then the Blog entry, then the About page, whose child is the
   * changelog (issue #708; it shows on the About page too, otherwise it could not be found).
   * A back entry leads to the map (issue #590) — to the last visited world page, not the world
   * root (issue #634).
   */
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { resolve } from "$app/paths";
  import * as Sidebar from "#components/ui/sidebar/index.js";
  import { DOC_SECTIONS, type DocSectionId } from "#lib/data/docs-sections.js";
  import { BLOG_POSTS } from "#lib/data/blog.js";
  import { getSettingsReturnPath } from "#lib/data/settings-return.js";
  import { online } from "svelte/reactivity/window";
  import { browser } from "$app/env";
  import BloknoteLogo from "#components/bloknote-logo.svelte";

  // Route ids instead of pathname matching: they are base-path independent and match the route
  // structure directly (page.route is only null on the prerendered 404 fallback, which is not
  // linked from here)
  const routeId = $derived(page.route?.id ?? "");
  const inDocs = $derived(routeId.startsWith("/docs"));
  const inBlog = $derived(routeId.startsWith("/blog"));
  const inAbout = $derived(routeId === "/about");
  const inChangelog = $derived(routeId === "/changelog");
  // Strictly false, like the offline indicator: `online.current` is undefined on the server and
  // during the first render, and the entry must not start greyed out before the state is known
  const offline = $derived(browser && online.current === false);

  /** The last world page visited before the sections, falling back to the world root */
  let backHref = $state(resolve("world"));
  onMount(() => {
    // "Back to the map" only ever leads to a world page (issue #675): the stored return path is
    // kept only when it is one, so a diagnostics page visited on the way cannot hijack the entry
    const stored = getSettingsReturnPath();
    const worldRoot = resolve("/world/[...slug]", { slug: "" });
    if (stored && (stored === worldRoot || stored.startsWith(`${worldRoot}/`) || stored.startsWith(`${worldRoot}?`))) {
      // The stored path is always a path of this app, so the Routes-typed href accepts the cast
      backHref = stored as typeof backHref;
    }
  });

  const docIcons: Record<DocSectionId, string> = {
    "how-it-works": "icon-[lucide--info]",
    "offline-data": "icon-[lucide--database]",
    osm: "icon-[lucide--map]",
    wikimedia: "icon-[lucide--image]",
    lexicons: "icon-[lucide--at-sign]",
  };

  /** Whether the current route is the given route id, with the given params when given */
  function isRoute(id: string, routeParams?: Record<string, string>): boolean {
    if (routeId !== id) return false;
    const params = page.params as Record<string, string | undefined>;
    return !routeParams || Object.entries(routeParams).every(([key, value]) => params[key] === value);
  }

  /** Whether the current route is the given one or any child route of it */
  function isRouteIn(id: string): boolean {
    return routeId === id || routeId.startsWith(`${id}/`);
  }
</script>

<Sidebar.Root>
  <Sidebar.Header>
    <div class="flex items-center gap-1 px-2 py-1">
      <a href={resolve("/")} aria-label="Go back to the home page" title="Go back to the home page" class="flex items-center gap-2 text-sm font-semibold tracking-tight">
        <BloknoteLogo class="size-4" />
        Bloknote
      </a>
    </div>
  </Sidebar.Header>
  <Sidebar.Content>
    <Sidebar.Group>
      <Sidebar.GroupContent>
        <!-- Less compact than the map sidebar: the settings/docs pages have plenty of space
             below the sections (issue #504) -->
        <Sidebar.Menu class="gap-1">
          <Sidebar.MenuItem>
            <Sidebar.MenuButton size="lg" href={backHref}>
              <span class="icon-[lucide--arrow-left] shrink-0 size-4"></span>
              Back to the map
            </Sidebar.MenuButton>
          </Sidebar.MenuItem>
          <Sidebar.Separator />
          <!-- Settings first (issue #676), then the Logbook (issue #613), which opens by default
               when the user is connected to Atmosphere, otherwise the Settings page does (see the
               profile button) -->
          <Sidebar.MenuItem>
            <Sidebar.MenuButton size="lg" href={resolve("/settings")} isActive={isRoute("/settings")}>
              <span class="icon-[lucide--settings] shrink-0 size-4"></span>
              Settings
            </Sidebar.MenuButton>
          </Sidebar.MenuItem>
          <Sidebar.MenuItem>
            <Sidebar.MenuButton size="lg" href={resolve("/settings/logbook")} isActive={isRouteIn("/settings/logbook")}>
              <span class="icon-[lucide--notebook-pen] shrink-0 size-4"></span>
              Logbook
            </Sidebar.MenuButton>
          </Sidebar.MenuItem>
          <Sidebar.MenuItem>
            <Sidebar.MenuButton size="lg" href={resolve("/settings/lists")} isActive={isRouteIn("/settings/lists")}>
              <span class="icon-[lucide--list] shrink-0 size-4"></span>
              Lists
            </Sidebar.MenuButton>
          </Sidebar.MenuItem>
          <Sidebar.Separator />
          <!-- Grade comparison is a standalone tool: the scales navigate with the in-page tabs of
               the layout, so a single entry is enough. It is fully offline, like the docs. -->
          <Sidebar.MenuItem>
            <Sidebar.MenuButton size="lg" href={resolve("/grade-comparison")} isActive={isRouteIn("/grade-comparison")}>
              <span class="icon-[lucide--signal] shrink-0 size-4"></span>
              Grade comparison
            </Sidebar.MenuButton>
          </Sidebar.MenuItem>
          <!-- The docs are a single entry, with the doc pages as children that only appear while
               browsing the docs (issue #613) -->
          <Sidebar.MenuItem>
            <Sidebar.MenuButton size="lg" href={resolve("/docs")} isActive={inDocs}>
              <span class="icon-[lucide--book-open] shrink-0 size-4"></span>
              Docs
            </Sidebar.MenuButton>
          </Sidebar.MenuItem>
          {#if inDocs}
            <Sidebar.MenuSub>
              {#each DOC_SECTIONS as section (section.id)}
                <Sidebar.MenuSubItem>
                  <Sidebar.MenuSubButton href={resolve("/docs/[section]", { section: section.id })} isActive={isRoute("/docs/[section]", { section: section.id })}>
                    <!-- @wc-ignore -->
                    <span class="{docIcons[section.id]} shrink-0 size-3.5"></span>
                    {section.title}
                  </Sidebar.MenuSubButton>
                </Sidebar.MenuSubItem>
              {/each}
            </Sidebar.MenuSub>
          {/if}
          <!-- The blog sits next to the docs, but it is online-only: greyed out while offline -->
          <Sidebar.MenuItem>
            <Sidebar.MenuButton
              size="lg"
              href={resolve("/blog")}
              isActive={inBlog}
              aria-disabled={offline}
              title={offline ? "The blog is only available online" : undefined}
            >
              <span class="icon-[lucide--newspaper] shrink-0 size-4"></span>
              Blog
            </Sidebar.MenuButton>
          </Sidebar.MenuItem>
          {#if inBlog}
            <Sidebar.MenuSub>
              {#each BLOG_POSTS as post (post.slug)}
                <Sidebar.MenuSubItem>
                  <Sidebar.MenuSubButton href={resolve("/blog/[post]", { post: post.slug })} isActive={isRoute("/blog/[post]", { post: post.slug })}>
                    {post.title}
                  </Sidebar.MenuSubButton>
                </Sidebar.MenuSubItem>
              {/each}
            </Sidebar.MenuSub>
          {/if}
          <Sidebar.Separator />
          <!-- The changelog is a child of the About page (issue #708), like the docs and blog
               children above: it is generated from the GitHub releases at deploy time, so it stays
               available offline like the docs. It shows on the About page too: a child that only
               appears on its own page could never be found. -->
          <Sidebar.MenuItem>
            <Sidebar.MenuButton size="lg" href={resolve("/about")} isActive={isRoute("/about")}>
              <span class="icon-[lucide--info] shrink-0 size-4"></span>
              About Bloknote
            </Sidebar.MenuButton>
          </Sidebar.MenuItem>
          {#if inAbout || inChangelog}
            <Sidebar.MenuSub>
              <Sidebar.MenuSubItem>
                <Sidebar.MenuSubButton href={resolve("/changelog")} isActive={inChangelog}>
                  <span class="icon-[lucide--history] shrink-0 size-3.5"></span>
                  Changelog
                </Sidebar.MenuSubButton>
              </Sidebar.MenuSubItem>
            </Sidebar.MenuSub>
          {/if}
        </Sidebar.Menu>
      </Sidebar.GroupContent>
    </Sidebar.Group>
  </Sidebar.Content>
</Sidebar.Root>


