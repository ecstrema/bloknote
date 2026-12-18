<script lang="ts">
  import { Button } from "#components/ui/button/index.js";
  import * as Sheet from "#components/ui/sheet/index.js";
  import { MAP_PROVIDERS, type MapCoordinates, type MapProvider } from "#lib/data/map-providers.js";
  import { findAttachedParking, findNearestParking } from "#lib/data/network/parking.js";
  import { settings } from "#lib/data/settings.svelte.js";
  import { IsMobile } from "#lib/hooks/is-mobile.svelte.js";
  import { featureToTypeOSM } from "@bloknote/osm-climbing";
  import type { OsmFeature } from "osm-api";
  import { getClimbingProviderLinks } from "#lib/data/climbing-providers.js";

  let {
    coordinates,
    name,
    feature,
    onshowmap,
  }: {
    coordinates: MapCoordinates;
    name?: string;
    feature?: OsmFeature;
    onshowmap?: () => void;
  } = $props();

  const isMobile = new IsMobile();
  let open = $state(false);
  let showMore = $state(false);
  /** The nearest parking around an area, when Overpass finds one: a better navigation target than the area's own center (issue #179) */
  let parkingCoordinates = $state<MapCoordinates>();
  /** The parking attached to this place as a `parking` relation member (issue #651) */
  let attachedParking = $state<MapCoordinates>();

  const parkingMember = $derived.by(() => {
    if (!feature || feature.type !== "relation") return undefined;
    return feature.members.find((m) => m.role === "parking");
  });

  // Areas navigate to the nearest parking: the dataset holds no parking data, so it is looked up
  // when the drawer opens and cached per feature for the session (issue #179)
  $effect(() => {
    if (!open || !feature || feature.type !== "relation" || featureToTypeOSM(feature) === "route") return;
    let cancelled = false;
    findNearestParking(`${feature.type}/${feature.id}`, coordinates).then((found) => {
      if (!cancelled && found) parkingCoordinates = found;
    });
    return () => (cancelled = true);
  });

  // A parking attached to the place wins over the nearest one found around it (issue #651)
  $effect(() => {
    if (!parkingMember) {
      attachedParking = undefined;
      return;
    }
    let cancelled = false;
    findAttachedParking(parkingMember).then((found) => {
      if (!cancelled && found) attachedParking = found;
    });
    return () => (cancelled = true);
  });

  const target = $derived(attachedParking ?? parkingCoordinates ?? coordinates);
  const enabledProviders = $derived(settings.getEnabledMapProviders(isMobile.current));
  const extraProviders = $derived(
    MAP_PROVIDERS.filter((provider) => !settings.isMapProviderEnabled(provider.id, isMobile.current)),
  );
  const climbingLinks = $derived(feature ? getClimbingProviderLinks(feature) : []);

  function linkAttrs(provider: MapProvider) {
    return provider.external ? { target: "_blank", rel: "noopener noreferrer" } : {};
  }

  function useProvider(provider: MapProvider, enabled: boolean) {
    // Using a provider from the "More" section promotes it into the defaults (issue #595)
    if (!enabled) settings.setMapProviderEnabled(provider.id, true, isMobile.current);
    open = false;
  }

  function climbingLabel(id: (typeof climbingLinks)[number]["id"]): string {
    return id === "thecrag" ? "theCrag" : id === "mountainproject" ? "Mountain Project" : "OpenClimbing";
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Trigger>
    {#snippet child({ props })}
      <Button {...props} variant="outline" size="sm" class="self-start">
        <span aria-hidden="true" class="icon-[lucide--map] shrink-0 size-4"></span>
        {feature ? "Open in..." : "Navigate..."}
      </Button>
    {/snippet}
  </Sheet.Trigger>

  <Sheet.Content side="bottom" class="mx-auto max-w-lg rounded-t-xl max-h-[85vh] overflow-y-auto">
    <Sheet.Header>
      <Sheet.Title>{feature ? "Open in..." : "Open in maps"}</Sheet.Title>
      <Sheet.Description>
        {name ? `Choose a maps provider for ${name}.` : "Choose a maps provider."}
        {#if !isMobile.current}
          Some options only open native apps on mobile devices.
        {/if}
        {#if attachedParking}
          Navigation starts at the parking attached to this place.
        {:else if parkingCoordinates}
          Navigation starts at the nearest parking.
        {/if}
      </Sheet.Description>
    </Sheet.Header>

    <div class="flex flex-col gap-2 px-4 pb-5">
      {#if onshowmap}
        <button
          type="button"
          class="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm hover:underline"
          onclick={() => {
            open = false;
            onshowmap();
          }}
        >
          <span class="font-medium">Show on map</span>
          <span class="icon-[lucide--map] size-4 text-muted-foreground" aria-hidden="true"></span>
        </button>
      {/if}

      {#if onshowmap || climbingLinks.length > 0}
        <p class="pt-1 text-xs font-medium text-muted-foreground">Navigate</p>
      {/if}
      {#if enabledProviders.length === 0}
        <p class="py-2 text-sm text-muted-foreground">No map providers enabled. Use "More" below to turn some on.</p>
      {:else}
        {#each enabledProviders as provider (provider.id)}
          {@render providerRow(provider, true)}
        {/each}
      {/if}

      {#if climbingLinks.length > 0}
        <p class="pt-2 text-xs font-medium text-muted-foreground">Climbing providers</p>
        {#each climbingLinks as link (link.id)}
          <a
            href={link.href}
            target="_blank"
            rel="noopener noreferrer"
            onclick={() => (open = false)}
            class="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm hover:underline"
          >
            <span class="font-medium">
              {link.direct ? climbingLabel(link.id) : `Search on ${climbingLabel(link.id)}`}
            </span>
            <span class="icon-[lucide--external-link] size-4 text-muted-foreground" aria-hidden="true"></span>
          </a>
        {/each}
      {/if}

      {#if showMore && extraProviders.length > 0}
        <div class="mt-2 border-t pt-3 flex flex-col gap-2">
          <p class="text-xs font-medium text-muted-foreground">More providers</p>
          {#each extraProviders as provider (provider.id)}
            {@render providerRow(provider, false)}
          {/each}
        </div>
      {/if}

      {#if extraProviders.length > 0 || showMore}
        <Button type="button" variant="ghost" size="sm" class="mt-1 self-start" onclick={() => (showMore = !showMore)}>
          {#if showMore}
            <span class="icon-[lucide--chevron-up] shrink-0 size-4"></span>
            Show fewer
          {:else}
            <span class="icon-[lucide--chevron-down] shrink-0 size-4"></span>
            More ({extraProviders.length})
          {/if}
        </Button>
      {/if}
    </div>
  </Sheet.Content>
</Sheet.Root>

{#snippet providerRow(provider: MapProvider, enabled: boolean)}
  <div class="flex items-center gap-2 rounded-md border px-3 py-2">
    <a
      href={provider.buildHref(target, name)}
      {...linkAttrs(provider)}
      onclick={() => useProvider(provider, enabled)}
      class="flex min-w-0 flex-1 items-center justify-between gap-2 text-sm hover:underline"
    >
      <div class="min-w-0">
        <div class="flex items-center gap-2 font-medium">
          <span>{provider.label}</span>
          {#if provider.mobileOnly}
            <span class="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">Mobile</span>
          {/if}
        </div>
        <p class="truncate text-xs text-muted-foreground">{provider.description}</p>
      </div>
      <span aria-hidden="true" class="icon-[lucide--external-link] shrink-0 size-4 shrink-0 text-muted-foreground"
      ></span>
    </a>
    <input
      type="checkbox"
      aria-label="Enable {provider.label}"
      title={enabled ? `Remove ${provider.label} from defaults` : `Add ${provider.label} to defaults`}
      class="size-4 shrink-0 accent-primary cursor-pointer"
      checked={enabled}
      onchange={(e) => settings.setMapProviderEnabled(provider.id, e.currentTarget.checked)}
    />
  </div>
{/snippet}
