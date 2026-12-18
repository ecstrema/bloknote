<script lang="ts">
  import ChildrenTable from "./children-table.svelte";
  import Loader from "#components/ui/loader.svelte";
  import type { OsmFeature } from "osm-api";
  import type { DataTree } from "#lib/types.js";
  import OverviewCard from "./overview-card.svelte";
  import RouteLogbook from "#lib/components/route-logbook.svelte";

  let {
    item = $bindable(),
    slug,
    coordinates,
    onshowmap,
  }: {
    item: DataTree<OsmFeature>;
    slug: string;
    coordinates?: { lat: number; lon: number };
    onshowmap?: () => void;
  } = $props();

  const feature = $derived(item.feature);
</script>

<OverviewCard {feature} featureSlug={slug} {coordinates} {onshowmap} />

{#await import("#lib/components/sector-stats.svelte")}
  <Loader class="h-24" />
{:then { default: SectorStats }}
  <SectorStats {slug} />
{/await}

<ChildrenTable bind:item />

<RouteLogbook {feature} />
