<script lang="ts">
  import { resolve } from "$app/paths";
  import { getLocalizedName } from "#lib/data/parse/localized-name.js";
  import { extractRouteStyle, getGrade, isProjectRoute, isViaFerrata, ROUTE_STYLE_LABELS } from "@bloknote/osm-climbing";
  import { getAreaKindLabel } from "#lib/data/parse/diagnostics.js";
  import { isIceRoute, isTradRoute } from "@bloknote/osm-climbing";
  import TradCamIcon from "#components/trad-cam-icon.svelte";
  import type { DataTree } from "#lib/types.js";
  import HolyGrade from "#components/grade/holy-grade.svelte";
  import { sortChildren, type SortedChildren } from "#components/shell/sidebar/utils.ts";
  import * as Table from "#components/ui/table/index.js";
  import type { OsmFeature } from "osm-api";
  import { searchState } from "#lib/components/shell/sidebar/search-state.svelte.js";
  import MiniSectorStats from "#components/mini-sector-stats.svelte";
  import { sidebarChartPreview } from "#lib/components/shell/sidebar/chart-preview.svelte.js";
  import { atproto, elementTicked } from "#lib/data/network/atproto.svelte.js";
  import TickButton from "#components/tick-button.svelte";
  import RouteRating from "#components/route-rating.svelte";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import { goto } from "$app/navigation";
  import { Button } from "#components/ui/button/index.js";

  const {
    item = $bindable(),
  }: {
    item: DataTree;
  } = $props();

  // TODO: reuse sorting done in sidebar? How bad is it for perf to sort again, like this? Maybe we can just pass the sorted list down from the parent component, but that would require a lot of refactoring.
  const allChildren: SortedChildren | undefined = $derived.by(() => sortChildren(item));

  const itemChildren = $derived.by(() => item.children ?? {});
  const visible = (slug: string) =>
    !searchState.active || !searchState.result || searchState.result.visible.has(slug);
  let tickedSlugs = $state<string[]>([]);
  $effect(() => {
    const refs = [...new Set(atproto.ticks.flatMap((tick) => tick.subject ? [
      `${tick.subject.type}-${tick.subject.id}`,
    ] : []))];
    if (!localDb.ready || refs.length === 0) {
      tickedSlugs = [];
      return;
    }
    let cancelled = false;
    localDb
      .getByOsmRefs(refs)
      .then((entries) => {
        if (!cancelled) tickedSlugs = Object.values(entries).map((entry) => entry.slug);
      })
      .catch((error: unknown) => console.error("Failed to resolve ticked children:", error));
    return () => {
      cancelled = true;
    };
  });
  const ticked = (slug: string, feature: DataTree["feature"]) =>
    feature.type !== "geographic" &&
    (elementTicked({ type: feature.type, id: feature.id }) ||
      tickedSlugs.some((tickedSlug) => tickedSlug.startsWith(`${slug}/`)));

  const areaSlugs = $derived([...(allChildren?.geographic ?? []), ...(allChildren?.area ?? [])]);
  const routeSlugs = $derived(allChildren?.route ?? []);
  // Via ferratas are routes for the tree, but they get their own table (issue #637)
  const viaFerrataSlugs = $derived(
    routeSlugs.filter((slug) => isViaFerrata((itemChildren[slug]!.feature as OsmFeature).tags || {})),
  );
  const pureRouteSlugs = $derived(
    routeSlugs.filter((slug) => !isViaFerrata((itemChildren[slug]!.feature as OsmFeature).tags || {})),
  );
  const gymSlugs = $derived(allChildren?.gym ?? []);
  const otherSlugs = $derived(allChildren?.other ?? []);

  // Hard cap on rendered rows (issue #520): a badly-tagged place can hold thousands of direct
  // children and rendering all of them mounts just as many components. Browsing shows a capped
  // window with a "show more" button; searching always shows every match.
  const CHILDREN_PAGE = 100;
  const CHILDREN_STEP = 200;
  let shownChildren = $state(CHILDREN_PAGE);
  const searching = $derived(searchState.active);
  const capped = (slugs: string[]) => (searching ? slugs : slugs.slice(0, shownChildren));
  const totalChildren = $derived(areaSlugs.length + routeSlugs.length + gymSlugs.length + otherSlugs.length);
  const shownChildrenCount = $derived(
    [areaSlugs, routeSlugs, gymSlugs, otherSlugs].reduce(
      (count, slugs) => count + Math.min(slugs.length, shownChildren),
      0,
    ),
  );

  const hasChildren = $derived(
    areaSlugs.length > 0 || routeSlugs.length > 0 || gymSlugs.length > 0 || otherSlugs.length > 0,
  );
  // The mixed-contents warning is about real routes sitting next to sectors: an area holding only
  // via ferratas beside its sectors is fine (issue #637)
  const mixedContents = $derived(
    item.feature.type !== "geographic" && (allChildren?.area.length ?? 0) > 0 && pureRouteSlugs.length > 0,
  );

  function openRow(slug: string) {
    void goto(resolve("/world/[...slug]", { slug }));
  }

  function clickRow(slug: string, event: MouseEvent) {
    if ((event.target as HTMLElement).closest("a, button")) return;
    openRow(slug);
  }

  function keyRow(slug: string, event: KeyboardEvent) {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    openRow(slug);
  }
</script>

{#if mixedContents}
  <p class="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">
    This area contains both sectors and routes. Move routes into their appropriate sectors where possible.
  </p>
{/if}

{#if areaSlugs.length > 0}
  <h2 class="text-lg font-semibold">Areas</h2>
  <Table.Root>
    <Table.Body>
      {#each capped(areaSlugs) as slug (slug)}
        {#if visible(slug)}
        {const child = $derived(itemChildren[slug]!)}
        <Table.Row
          class="cursor-pointer even:bg-muted/30"
          tabindex={0}
          role="link"
          onclick={(event) => clickRow(slug, event)}
          onkeydown={(event) => keyRow(slug, event)}
        >
          <Table.Cell class="font-medium">
            <a href={resolve("/world/[...slug]", { slug })}>
              {getLocalizedName(child.feature) || "No Name"}
            </a>
            {#if child.feature.type !== "geographic"}
              <span
                class="ml-1.5 inline-block rounded bg-muted px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground no-underline"
              >
                {getAreaKindLabel(child.feature)}
              </span>
            {/if}
          </Table.Cell>
          <!-- The graph popup opens from the tiny chart only, not from the whole row (issue #502) -->
          <Table.Cell class="w-32">
            <MiniSectorStats
              {slug}
              onmouseenter={(event) =>
                sidebarChartPreview.show(child, slug, event.currentTarget as HTMLElement)}
              onmouseleave={() => sidebarChartPreview.scheduleClose()}
            />
          </Table.Cell>
          <Table.Cell class="w-8 text-center">
            {#if ticked(slug, child.feature)}
              <span
                class="icon-[lucide--check] size-4 text-emerald-600"
                title="You have logged routes in this area"
                aria-label="You have logged routes in this area"
              ></span>
            {/if}
          </Table.Cell>
        </Table.Row>
        {/if}
      {/each}
    </Table.Body>
  </Table.Root>
{/if}

{#if pureRouteSlugs.length > 0}
  <h2 class="text-lg font-semibold">Routes</h2>
  <Table.Root>
    <Table.Body>
      {#each capped(pureRouteSlugs) as slug (slug)}
        {#if visible(slug)}
        {const child = $derived(itemChildren[slug]!)}
        {const routeTags = $derived((child.feature as OsmFeature).tags || {})}
        {const grade = $derived(getGrade(routeTags))}
        {const routeStyle = $derived(extractRouteStyle(routeTags))}
        <Table.Row
          class="cursor-pointer even:bg-muted/30"
          tabindex={0}
          role="link"
          onclick={(event) => clickRow(slug, event)}
          onkeydown={(event) => keyRow(slug, event)}
        >
          <Table.Cell>
            <a href={resolve("/world/[...slug]", { slug })} class="font-medium">
              {getLocalizedName(child.feature) || "No Name"}
            </a>
          </Table.Cell>
          <Table.Cell>
            <span class="inline-flex items-center gap-1">
              {#if grade}
                <HolyGrade class="text-xs font-semibold" grade={grade.v} />
              {:else if !isProjectRoute(routeTags)}
                <span class="icon-[lucide--circle-question-mark] shrink-0 size-5 text-destructive"></span>
              {/if}
              {#if isTradRoute(routeTags)}
                <TradCamIcon />
              {/if}
              {#if isIceRoute(routeTags)}
                <span
                  aria-label="Ice / dry-tooling route"
                  class="icon-[lucide--snowflake] shrink-0 size-3.5 text-cyan-500"
                ></span>
              {/if}
              {#if routeStyle}
                <span class="text-xs text-muted-foreground">
                  {ROUTE_STYLE_LABELS[routeStyle] ?? routeStyle}
                </span>
              {/if}
            </span>
          </Table.Cell>
          <Table.Cell class="w-32">
            <RouteRating feature={child.feature as OsmFeature} />
          </Table.Cell>
          <Table.Cell class="w-10 text-center">
            <TickButton feature={child.feature as OsmFeature} side="left" />
          </Table.Cell>
        </Table.Row>
        {/if}
      {/each}
    </Table.Body>
  </Table.Root>
{/if}

{#if viaFerrataSlugs.length > 0}
  <!-- Via ferratas in their own table, not mixed with the routes (issue #637) -->
  <h2 class="text-lg font-semibold">Via ferratas</h2>
  <Table.Root>
    <Table.Body>
      {#each capped(viaFerrataSlugs) as slug (slug)}
        {#if visible(slug)}
        {const child = $derived(itemChildren[slug]!)}
        {const routeTags = $derived((child.feature as OsmFeature).tags || {})}
        {const grade = $derived(getGrade(routeTags))}
        <Table.Row
          class="cursor-pointer even:bg-muted/30"
          tabindex={0}
          role="link"
          onclick={(event) => clickRow(slug, event)}
          onkeydown={(event) => keyRow(slug, event)}
        >
          <Table.Cell>
            <a href={resolve("/world/[...slug]", { slug })} class="font-medium">
              {getLocalizedName(child.feature) || "No Name"}
            </a>
          </Table.Cell>
          <Table.Cell>
            <span class="inline-flex items-center gap-1">
              {#if grade}
                <HolyGrade class="text-xs font-semibold" grade={grade.v} />
              {:else if !isProjectRoute(routeTags)}
                <span class="icon-[lucide--circle-question-mark] shrink-0 size-5 text-destructive"></span>
              {/if}
            </span>
          </Table.Cell>
          <Table.Cell class="w-32">
            <RouteRating feature={child.feature as OsmFeature} />
          </Table.Cell>
          <Table.Cell class="w-10 text-center">
            <TickButton feature={child.feature as OsmFeature} side="left" />
          </Table.Cell>
        </Table.Row>
        {/if}
      {/each}
    </Table.Body>
  </Table.Root>
{/if}

{#if gymSlugs.length > 0}
  <h2 class="text-lg font-semibold">Climbing gyms</h2>
  <Table.Root>
    <Table.Body>
      {#each capped(gymSlugs) as slug (slug)}
        {#if visible(slug)}
        {const child = $derived(itemChildren[slug]!)}
        <Table.Row
          class="cursor-pointer even:bg-muted/30"
          tabindex={0}
          role="link"
          onclick={(event) => clickRow(slug, event)}
          onkeydown={(event) => keyRow(slug, event)}
        >
          <Table.Cell class="font-medium">
            <a href={resolve("/world/[...slug]", { slug })} class="flex gap-1 items-center">
              <span class="icon-[lucide--building] shrink-0 size-5"></span>
              {getLocalizedName(child.feature) || "No Name"}
            </a>
          </Table.Cell>
          <Table.Cell class="text-xs text-muted-foreground">Gym</Table.Cell>
          <Table.Cell class="w-8"></Table.Cell>
        </Table.Row>
        {/if}
      {/each}
    </Table.Body>
  </Table.Root>
{/if}

{#if otherSlugs.length > 0}
  <!-- leisure=pitch climbing pitches and other unclassified places (issue #480) -->
  <h2 class="text-lg font-semibold">Other places</h2>
  <Table.Root>
    <Table.Body>
      {#each capped(otherSlugs) as slug (slug)}
        {#if visible(slug)}
        {const child = $derived(itemChildren[slug]!)}
        <Table.Row
          class="cursor-pointer even:bg-muted/30"
          tabindex={0}
          role="link"
          onclick={(event) => clickRow(slug, event)}
          onkeydown={(event) => keyRow(slug, event)}
        >
          <Table.Cell class="font-medium">
            <a href={resolve("/world/[...slug]", { slug })}>
              {getLocalizedName(child.feature) || "No Name"}
            </a>
          </Table.Cell>
          <Table.Cell></Table.Cell>
          <Table.Cell class="w-8"></Table.Cell>
        </Table.Row>
        {/if}
      {/each}
    </Table.Body>
  </Table.Root>
{/if}

{#if !searching && shownChildrenCount < totalChildren}
  <Button variant="outline" size="sm" onclick={() => (shownChildren += CHILDREN_STEP)}>
    Show more ({totalChildren - shownChildrenCount} remaining)
  </Button>
{/if}

{#if !hasChildren}
  <p class="text-sm text-muted-foreground">No children</p>
{/if}
