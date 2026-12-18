<script lang="ts">
  import type { DataTree } from "#lib/types.js";
  import ChildrenTable from "./children-table.svelte";
  import type { GeographicFolderElement } from "@bloknote/common";
  import { getDefaultGradingScales } from "#lib/data/parse/region-grading.js";
  import { page } from "$app/state";
  import Loader from "#components/ui/loader.svelte";
  import IdleDeferred from "#lib/components/idle-defer.svelte";

  let {
    item = $bindable(),
  }: {
    item: DataTree<GeographicFolderElement>;
  } = $props();

  const slug = $derived(page.params.slug ?? "");
  const defaultScales = $derived(getDefaultGradingScales(slug));
</script>

{#if slug}
  <p class="text-xs text-muted-foreground">
    Local grading schemes: <span class="font-medium text-foreground">{defaultScales.route}</span> (routes) ·
    <span class="font-medium text-foreground">{defaultScales.boulder}</span> (boulders)
  </p>
{/if}

{#await import("#lib/components/sector-stats.svelte")}
  <Loader class="h-24" />
{:then { default: SectorStats }}
  <!-- Charts render on idle time: they are heavy and must not delay the first interactions (issue #434) -->
  <IdleDeferred>
    <SectorStats {slug} />
  </IdleDeferred>
{/await}
<ChildrenTable bind:item />
