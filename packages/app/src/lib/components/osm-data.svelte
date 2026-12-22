<script lang="ts">
  import { getFeature, type OsmNode, type OsmRelation, type OsmWay } from "osm-api";
  import { errorMessage } from "#lib/helpers/errors.js";
  import * as Collapsible from "#components/ui/collapsible/index.js";

  /**
   * Live OSM data of a route (issue #280): the nodes of a way, or the members of a relation with
   * the tagged nodes of its member ways. Route parts (bottom/top points, split via ferrata
   * segments) carry no page of their own: this is where their data is shown.
   */
  let { element }: { element: OsmWay | OsmRelation } = $props();

  interface ElementData {
    type: string;
    id: number;
    lat?: number;
    lon?: number;
    tags: Record<string, string> | undefined;
    /** Tagged nodes, for a way */
    nodes?: ElementData[];
  }

  let entries = $state<ElementData[]>();
  let error = $state<string>();

  $effect(() => {
    // The dataset only carries the element itself: the full node/member list comes live from OSM
    entries = undefined;
    error = undefined;
    let cancelled = false;
    getFeature(element.type, element.id, true)
      .then((features) => {
        if (cancelled) return;
        if (element.type === "way") {
          entries = features
            .filter((f): f is OsmNode => f.type === "node")
            .map((node) => ({ type: "node", id: node.id, lat: node.lat, lon: node.lon, tags: node.tags }));
          return;
        }
        const relation = features.find((f): f is OsmRelation => f.type === "relation");
        if (!relation) return;
        const byRef = new Map(features.map((f) => [`${f.type}/${f.id}`, f]));
        entries = relation.members.map((member) => {
          const feature = byRef.get(`${member.type}/${member.ref}`);
          if (!feature) return { type: member.type, id: member.ref, tags: undefined };
          const entry: ElementData = { type: member.type, id: feature.id, tags: feature.tags };
          if (feature.type === "way") {
            // Only tagged nodes are shown: the geometry nodes of a segment way are noise here
            const nodes = (feature.nodes ?? [])
              .map((id) => byRef.get(`node/${id}`))
              .filter((node): node is OsmNode => node !== undefined && node.tags !== undefined && Object.keys(node.tags).length > 0);
            if (nodes.length > 0) entry.nodes = nodes.map((node) => ({ type: "node", id: node.id, tags: node.tags }));
          }
          return entry;
        });
      })
      .catch((e) => {
        if (!cancelled) error = errorMessage(e, "Could not load the data.");
      });
    return () => {
      cancelled = true;
    };
  });
</script>

<Collapsible.Root class="text-sm">
  <Collapsible.Trigger
    class="flex w-fit items-center gap-1.5 rounded text-sm font-semibold hover:text-foreground"
    aria-label={element.type === "way" ? "Show the nodes of this way" : "Show the members of this relation"}
  >
    <span
      aria-hidden="true"
      class="icon-[lucide--chevron-right] size-4 shrink-0 transition-transform"
      class:rotate-90={entries !== undefined && entries.length > 0}
    ></span>
    {element.type === "way" ? "Way nodes" : "Relation members"}
  </Collapsible.Trigger>

  <Collapsible.Content class="flex flex-col gap-2 pt-2">
    {#if error}
      <p class="text-xs text-destructive">{error}</p>
    {:else if entries === undefined}
      <p class="text-xs text-muted-foreground">Loading the data...</p>
    {:else if entries.length === 0}
      <p class="text-xs text-muted-foreground">No members.</p>
    {:else}
      <ul class="flex flex-col gap-1.5">
        {#each entries as entry, index (entry.type + entry.id + index)}
          <li class="flex flex-col gap-0.5 rounded border p-2 text-xs">
            <div class="flex flex-wrap items-center gap-2">
              <a
                href={`https://www.openstreetmap.org/${entry.type}/${entry.id}`}
                target="_blank"
                rel="noopener noreferrer"
                class="font-medium underline underline-offset-2"
              >
                {entry.type}/{entry.id}
              </a>
              {#if entry.lat !== undefined && entry.lon !== undefined}
                <span class="text-muted-foreground">{entry.lat.toFixed(5)}, {entry.lon.toFixed(5)}</span>
              {/if}
              {#if entry.tags?.name}
                <span class="text-muted-foreground">{entry.tags.name}</span>
              {/if}
            </div>
            {#if entry.tags && Object.keys(entry.tags).length > 0}
              <div class="flex flex-wrap gap-1 pt-0.5">
                {#each Object.entries(entry.tags) as [key, value] (key)}
                  <span class="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{key}={value}</span>
                {/each}
              </div>
            {/if}
            {#if entry.nodes}
              <ul class="flex flex-col gap-0.5 ps-3 pt-0.5">
                {#each entry.nodes as node, nodeIndex (node.id + "-" + nodeIndex)}
                  <li class="flex flex-wrap items-center gap-2">
                    <a
                      href={`https://www.openstreetmap.org/node/${node.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      class="underline underline-offset-2"
                    >
                      node/{node.id}
                    </a>
                    {#each Object.entries(node.tags ?? {}) as [key, value] (key)}
                      <span class="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{key}={value}</span>
                    {/each}
                  </li>
                {/each}
              </ul>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </Collapsible.Content>
</Collapsible.Root>