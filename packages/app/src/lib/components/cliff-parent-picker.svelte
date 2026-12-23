<script lang="ts">
  /**
   * Parent picker of a cliff way (issue #536): a tree view like the sidebar one, but only the
   * sectors and crags are selectable — regions only give the tree its shape. A search at the top
   * filters the loaded sectors by name. Picking one attaches the cliff way to it. When
   * `oncreate` is set, a form at the bottom creates a new sector under the open place holding
   * only the cliff way (issue #788).
   */
  import { Button } from "#components/ui/button/index.js";
  import * as Dialog from "#components/ui/dialog/index.js";
  import { Input } from "#components/ui/input/index.js";
  import { getAppState } from "#lib/data/app-state.js";
  import { featureToType } from "#lib/data/parse/data.js";
  import { getLocalizedName } from "#lib/data/parse/localized-name.js";
  import type { DataTree } from "#lib/types.js";
  import { SvelteSet } from "svelte/reactivity";
  import type { OsmFeature } from "osm-api";

  let {
    open = $bindable(false),
    cliffKey = undefined,
    initialSlug = "",
    onpicked,
    oncreate,
  }: {
    open?: boolean;
    /** Key of the cliff way being attached (`cliff/w123`), shown in the dialog title */
    cliffKey?: string;
    /** Slug of the place the map is currently on: its ancestors start expanded, and a new
     * sector is created under it */
    initialSlug?: string;
    onpicked: (slug: string) => void;
    /** When set, a form offers creating a new sector with this name under the open place */
    oncreate?: (name: string) => void;
  } = $props();

  const appState = getAppState();

  let search = $state("");
  let newSectorName = $state("");
  const expanded = new SvelteSet<string>();

  /** Label of the open place, shown in the new-sector form */
  const placeLabel = $derived(labelOf(initialSlug || "", appState.tree.getReactiveNode(initialSlug || "")));

  /** True when the feature is a sector or crag: the only pickable parents (issue #536) */
  function isArea(feature: OsmFeature): boolean {
    return feature.type === "relation" && featureToType(feature) === "area";
  }

  function labelOf(slug: string, node: DataTree | undefined): string {
    return (node ? getLocalizedName(node.feature) : undefined) ?? slug.split("/").pop() ?? slug;
  }

  /** Path labels of a slug, from the world root down to it (shown in the search results) */
  function pathOf(slug: string): string {
    const segments = slug.split("/");
    return segments
      .map((_, index) => {
        const prefix = segments.slice(0, index + 1).join("/");
        return labelOf(prefix, appState.tree.getReactiveNode(prefix));
      })
      .join(" › ");
  }

  $effect(() => {
    if (!open) return;
    search = "";
    newSectorName = "";
    expanded.clear();
    // The world regions and the ancestors of the current place load right away, so the tree
    // opens where the cliff sits
    void appState.fetchChildren("");
    const segments = initialSlug.split("/");
    for (let index = 0; index < segments.length; index++) {
      const slug = segments.slice(0, index + 1).join("/");
      expanded.add(slug);
      void appState.fetchChildren(slug);
    }
  });

  function toggle(slug: string) {
    if (expanded.has(slug)) {
      expanded.delete(slug);
      return;
    }
    expanded.add(slug);
    void appState.fetchChildren(slug);
  }

  function pick(slug: string) {
    onpicked(slug);
    open = false;
  }

  /** Creates a new sector under the open place holding only the cliff way (issue #788) */
  function createSector(event: SubmitEvent) {
    event.preventDefault();
    const name = newSectorName.trim();
    if (!name) return;
    oncreate?.(name);
    open = false;
  }

  /** Every loaded sector/crag matching the search, with its full path (flat list) */
  const searchResults = $derived.by(() => {
    const query = search.trim().toLowerCase();
    if (!query) return [];
    const results: { slug: string; label: string; path: string }[] = [];
    const visit = (node: DataTree | undefined) => {
      for (const [childSlug, child] of Object.entries(node?.children ?? {})) {
        if (child.feature.type !== "geographic" && isArea(child.feature as OsmFeature)) {
          const label = getLocalizedName(child.feature) ?? childSlug;
          if (label.toLowerCase().includes(query)) {
            results.push({ slug: childSlug, label, path: pathOf(childSlug) });
          }
        }
        visit(child);
      }
    };
    visit(appState.tree.getReactiveNode(""));
    return results;
  });
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-md">
    <Dialog.Header>
      <Dialog.Title>Attach to a sector</Dialog.Title>
      <Dialog.Description>
        {cliffKey ? `${cliffKey} becomes a member of` : "The cliff way becomes a member of"} the picked sector or crag.
        Regions cannot hold it directly.
      </Dialog.Description>
    </Dialog.Header>

    <Input bind:value={search} placeholder="Search sectors by name" aria-label="Search sectors by name" />

    {#if search.trim()}
      <ul class="flex max-h-80 flex-col gap-0.5 overflow-y-auto">
        {#each searchResults as result (result.slug)}
          <li>
            <button
              type="button"
              class="w-full rounded-md px-2 py-1.5 text-start text-sm hover:bg-muted"
              onclick={() => pick(result.slug)}
            >
              <span class="font-medium">{result.label}</span>
              <span class="block text-xs text-muted-foreground">{result.path}</span>
            </button>
          </li>
        {:else}
          <li class="px-2 py-1.5 text-sm text-muted-foreground">No loaded sector matches.</li>
        {/each}
      </ul>
    {:else}
      {@const root = appState.tree.getReactiveNode("")}
      <ul class="flex max-h-80 flex-col gap-0.5 overflow-y-auto">
        {#each Object.entries(root?.children ?? {}) as [slug, child] (slug)}
          {@render row(slug, child, 0)}
        {/each}
      </ul>
    {/if}

    {#if oncreate}
      <!-- New sector holding only the cliff way (issue #788) -->
      <form class="flex items-center gap-2 border-t pt-3" onsubmit={createSector}>
        <Input
          bind:value={newSectorName}
          placeholder="New sector under {placeLabel}"
          aria-label="New sector name"
          class="flex-1"
        />
        <Button type="submit" size="sm" disabled={!newSectorName.trim()}>Create</Button>
      </form>
    {/if}

    <Dialog.Footer>
      <Dialog.Close>
        {#snippet child({ props })}
          <Button {...props} type="button" variant="outline">Cancel</Button>
        {/snippet}
      </Dialog.Close>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

{#snippet row(slug: string, node: DataTree, depth: number)}
  {@const feature = node.feature}
  {@const isGeographic = feature.type === "geographic"}
  {@const selectable = !isGeographic && isArea(feature as OsmFeature)}
  {@const label = labelOf(slug, node)}
  <li>
    <div class="flex items-center gap-1 rounded-md px-1 py-0.5" style={`padding-left: ${depth * 15 + 4}px`}>
      {#if isGeographic}
        <button
          type="button"
          class="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted"
          aria-label={expanded.has(slug) ? `Collapse ${label}` : `Expand ${label}`}
          aria-expanded={expanded.has(slug)}
          onclick={() => toggle(slug)}
        >
          <span
            class={`icon-[lucide--chevron-right] size-3.5 transition-transform ${expanded.has(slug) ? "rotate-90" : ""}`}
          ></span>
        </button>
      {:else}
        <span class="size-5 shrink-0"></span>
      {/if}
      {#if selectable}
        <button
          type="button"
          class="flex-1 truncate rounded px-1.5 py-1 text-start text-sm hover:bg-muted"
          title={`Attach the cliff way to ${label}`}
          onclick={() => pick(slug)}
        >
          {label}
        </button>
      {:else}
        <span class={`flex-1 truncate py-1 text-sm ${isGeographic ? "font-medium" : "text-muted-foreground"}`}
          >{label}</span
        >
      {/if}
    </div>
    {#if isGeographic && expanded.has(slug)}
      <ul>
        {#each Object.entries(node.children ?? {}) as [childSlug, child] (childSlug)}
          {@render row(childSlug, child, depth + 1)}
        {/each}
      </ul>
    {/if}
  </li>
{/snippet}
