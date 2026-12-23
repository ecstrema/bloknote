<script lang="ts">
  /**
   * Page of a cliff or boulder way (issue #798): the ways live outside of the data tree, so the
   * page only offers the OSM data panel — the name and the tags are editable here, while the
   * geometry is drawn and reshaped on the map of its sector.
   */
  import { Button } from "#components/ui/button/index.js";
  import EditableName from "#components/editable/editable-name.svelte";
  import EditableTags from "#components/editable/editable-tags.svelte";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import type { DataTree } from "#lib/types.js";
  import { cliffWayKind, type CliffWayKind } from "#lib/data/cliff-ways.svelte.js";
  import type { OsmWay } from "osm-api";

  let { item, slug }: { item: DataTree; slug: string } = $props();

  const way = $derived(item.feature as OsmWay);
  const kind = $derived<CliffWayKind>(cliffWayKind(way));

  /** Back to the map of the sector holding the cliff, with the cliff still selected for editing */
  function editOnMap() {
    const url = new URL(resolve("/world/[...slug]", { slug: page.params.slug ?? "" }), page.url.origin);
    url.searchParams.set("tab", "map");
    void goto(url, { state: page.state });
  }
</script>

<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
  <span aria-hidden="true" class="icon-[lucide--mountain] shrink-0 size-6"></span>
  <EditableName feature={way} featureSlug={slug} />
  <span class="rounded bg-muted px-1.5 py-0.5 text-[11px] whitespace-nowrap text-muted-foreground">
    {kind === "boulder" ? "Boulder" : "Cliff"}
  </span>
  {#if way.id > 0}
    <a
      href={`https://www.openstreetmap.org/way/${way.id}`}
      target="_blank"
      rel="noopener noreferrer"
      class="inline-flex items-center gap-1 text-sm text-muted-foreground underline underline-offset-2 hover:text-foreground"
    >
      way/{way.id}
      <span aria-hidden="true" class="icon-[lucide--external-link] size-3.5"></span>
    </a>
  {/if}
  <Button size="sm" variant="outline" class="ms-auto" onclick={editOnMap}>
    <span aria-hidden="true" class="icon-[lucide--map] size-4 shrink-0"></span>
    Edit geometry on the map
  </Button>
</div>

<p class="text-sm text-muted-foreground">
  This {kind === "boulder" ? "boulder" : "cliff"} is drawn on the map: open it there to reshape the
  way, split it or attach it to a sector. Its tags are edited below.
</p>

<EditableTags feature={way} featureSlug={slug} />
