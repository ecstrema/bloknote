<script lang="ts">
  import CommonsTopo from "#lib/components/commons-topo.svelte";
  import EditableDescription from "#components/editable/editable-description.svelte";
  import WeatherWidget from "#lib/components/weather-widget.svelte";
  import MapLinks from "#lib/components/map-links.svelte";
  import type { OsmFeature } from "osm-api";
  import { featureToType } from "#lib/data/parse/data.js";
  import { Button } from "#components/ui/button/index.js";
  import ClimbingStyles from "#components/climbing-styles.svelte";
  import { resolve } from "$app/paths";
  import EditableTag from "#components/editable/editable-tag.svelte";
  import { classifyClimbStyle } from "@bloknote/osm-climbing";
  import { bleauLink, websiteLinks, wikipediaLink } from "#lib/data/parse/tag-links.js";
  import { i18n } from "#lib/i18n.svelte.js";

  let {
    feature,
    featureSlug,
    coordinates,
    onshowmap,
  }: {
    feature: OsmFeature;
    featureSlug: string;
    coordinates?: { lat: number; lon: number };
    onshowmap?: () => void;
  } = $props();

  const route = $derived(featureToType(feature) === "route");
  const tags = $derived(feature.tags ?? {});
  // Boulders have no bolts: do not offer to set their number (issue #551)
  const boulder = $derived(classifyClimbStyle(tags) === "boulder");
  const wikipedia = $derived(wikipediaLink(tags, i18n.locale));
  const bleau = $derived(bleauLink(tags));
  const websites = $derived(websiteLinks(tags));
  let weatherExpanded = $state(false);
  let previousSlug = $state<string>();

  $effect(() => {
    const slug = featureSlug;
    if (previousSlug === undefined) {
      previousSlug = slug;
      return;
    }
    if (slug === previousSlug) return;
    previousSlug = slug;
    weatherExpanded = false;
  });
</script>

<section class="overflow-hidden rounded-md border" aria-label="{route ? 'Route' : 'Area'} overview">
  <!-- Compact image next to the information on mobile, for routes (issue #410) and areas alike:
       a full-width square image took up the whole phone screen (issue #653) -->
  <div class="grid grid-cols-[7rem_minmax(0,1fr)] sm:grid-cols-[12rem_minmax(0,1fr)_auto]">
    <div class="border-r">
      <CommonsTopo {feature} {featureSlug} embedded />
    </div>

    <div class="flex min-w-0 flex-col gap-3 p-3.5">
      <EditableDescription {feature} {featureSlug} />
      {#if route}
        <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
          {#if !boulder}
            <span class="inline-flex items-center gap-1.5">
              <EditableTag
                {feature}
                {featureSlug}
                tagKey="climbing:bolts"
                singleLine
                class="w-8 text-right text-sm"
                placeholder="?"
                aria-label="Number of bolts"
              />
              <span>bolts</span>
            </span>
          {/if}
          <span class="inline-flex items-center gap-1.5">
            <EditableTag
              {feature}
              {featureSlug}
              tagKey="author"
              singleLine
              class="min-w-36 text-sm"
              placeholder="First ascensionist"
              aria-label="First ascensionist"
            />
          </span>
        </div>
        <!-- Without coordinates there is no "Open in..." button: keep the direct one (issue #410) -->
        {#if onshowmap && !coordinates}
          <Button class="self-start" size="sm" variant="outline" onclick={onshowmap}>
            <span class="icon-[lucide--map] size-4" aria-hidden="true"></span>
            Show on map
          </Button>
        {/if}
      {:else if coordinates && !weatherExpanded}
        <ClimbingStyles {feature} />
        <WeatherWidget {coordinates} compact bind:expanded={weatherExpanded} />
      {:else}
        <ClimbingStyles {feature} />
      {/if}
    </div>

    <div
      class="col-span-2 flex flex-wrap items-start gap-2 border-t p-3.5 sm:col-span-1 sm:flex-col sm:border-t-0 sm:border-l"
    >
      {#if coordinates}
        <MapLinks {coordinates} name={tags.name} {feature} {onshowmap} />
      {/if}
      {#if wikipedia}
        <!-- The article in the reader's language when it is tagged (issue #723) -->
        <Button href={wikipedia} target="_blank" rel="noopener noreferrer" variant="outline" size="sm">
          <span class="icon-[lucide--book-open] shrink-0 size-4" aria-hidden="true"></span>
          Wikipedia
        </Button>
      {/if}
      {#each websites as website (website)}
        <!-- website, contact:website, url and website:* (issue #731) -->
        <Button href={website} target="_blank" rel="noopener noreferrer" variant="outline" size="sm" class="max-w-full">
          <span class="icon-[lucide--globe] shrink-0 size-4" aria-hidden="true"></span>
          <span class="truncate">{new URL(website).hostname.replace(/^www\./, "")}</span>
        </Button>
      {/each}
      {#if bleau}
        <Button href={bleau} target="_blank" rel="noopener noreferrer" variant="outline" size="sm">
          <span class="icon-[lucide--mountain] shrink-0 size-4" aria-hidden="true"></span>
          bleau.info
        </Button>
      {/if}
      {#if !route}
        <a
          href={resolve(`/print?slug=${encodeURIComponent(featureSlug)}`)}
          class="inline-flex size-8 items-center justify-center rounded-md border text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label="Print this sector"
          title="Print"
        >
          <span class="icon-[lucide--printer] size-4" aria-hidden="true"></span>
        </a>
      {/if}
    </div>
  </div>

  {#if !route && coordinates && weatherExpanded}
    <div class="border-t p-3.5">
      <WeatherWidget {coordinates} compact bind:expanded={weatherExpanded} />
    </div>
  {/if}
</section>
