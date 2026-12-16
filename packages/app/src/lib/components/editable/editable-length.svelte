<script lang="ts">
  import { getAppState } from "#lib/data/app-state.js";
  import { isMultipitchRoute, parseClimbingLength } from "@bloknote/osm-climbing";
  import { extractRouteStyle } from "@bloknote/osm-climbing";
  import { cn } from "#lib/utils.js";
  import { settings } from "#lib/data/settings.svelte.js";
  import type { OsmFeature } from "osm-api";
  import EditableTextarea from "./editable-textarea.svelte";
  import { Button } from "#components/ui/button/index.js";

  const {
    feature,
    featureSlug,
  }: {
    feature: OsmFeature;
    featureSlug: string;
  } = $props();

  const appState = getAppState();

  const rawLength = $derived(feature.tags?.["climbing:length"]);
  const parsedLength = $derived(parseClimbingLength(rawLength));
  const length = $derived(parsedLength?.meters);
  // In imperial mode the field shows feet (issue #609): the OSM tag keeps the metres
  const formatted = $derived(
    length === undefined
      ? ""
      : settings.imperial
        ? String(Number((length / 0.3048).toFixed(1)))
        : `${length}`,
  );
  const isBoulder = $derived(extractRouteStyle(feature.tags ?? {}) === "boulder");
  const isMultipitch = $derived(isMultipitchRoute(feature.tags));

  let draft = $state("");
  let focused = $state(false);
  let invalid = $state(false);
  const inputValue = $derived(focused ? draft : formatted);
  const hasValidNumber = $derived(
    !invalid && /^\d+(?:[.,]\d+)?\s*(?:'|ft|feet|foot|m)?$/i.test(inputValue.trim()),
  );

  /**
   * Applies the length live. Accepts a number of metres, or an empty value to remove the length.
   * In imperial mode the number is feet (issue #609): the OSM tag is still written in metres.
   */
  function setLength(input: string) {
    const value = input.trim().replace(",", ".");
    if (settings.imperial) {
      const match = value.match(/^(\d+(?:\.\d+)?)\s*(?:'|ft|feet|foot)?$/i);
      invalid = !!value && !match;
      if (invalid || !match) {
        if (!value) appState.setTag(featureSlug, "climbing:length", undefined);
        return;
      }
      const meters = Math.round(Number(match[1]) * 0.3048 * 100) / 100;
      appState.setTag(featureSlug, "climbing:length", `${meters}`);
      return;
    }
    const match = value.match(/^(\d+(?:\.\d+)?)\s*m?$/);

    invalid = !!value && !match;
    if (invalid) return;

    appState.setTag(featureSlug, "climbing:length", match?.[1]);
  }

  function rewriteFeetAsMeters() {
    if (parsedLength?.sourceUnit !== "feet") return;
    const meters = Math.round(parsedLength.meters * 100) / 100;
    appState.setTag(featureSlug, "climbing:length", `${meters}`);
  }
</script>

{#if length !== undefined || appState.osmUser.loggedIn}
  <div class="flex flex-col items-start gap-1">
    <!-- @wc-context: The length of a climbing route, or the height of a boulder, in meters -->
    <span class="flex items-baseline gap-1 text-muted-foreground" title={isBoulder ? "Boulder height" : "Route length"}>
      <EditableTextarea
        singleLine
        class={cn("focus:cursor-text", appState.osmUser.loggedIn && "cursor-pointer", invalid && "text-destructive")}
        value={inputValue}
        placeholder={isBoulder ? "Height" : "Length"}
        oninput={(event) => {
          draft = event.currentTarget.value;
          setLength(draft);
        }}
        onfocus={() => {
          draft = formatted;
          focused = true;
        }}
        onblur={() => {
          focused = false;
          invalid = false;
        }}
      />
      {#if hasValidNumber}
        <span>{settings.imperial ? "ft" : "m"}</span>
      {/if}
      {#if length !== undefined && length > 30 && !isMultipitch}
        <span
          aria-label="Route length exceeds 30 meters"
          title="Route length exceeds 30 meters"
          class="icon-[lucide--triangle-alert] shrink-0 size-3 text-amber-600"
        ></span>
      {/if}
    </span>
    {#if parsedLength?.sourceUnit === "feet"}
      <div class="flex flex-wrap items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400" role="note">
        <span aria-hidden="true" class="icon-[lucide--triangle-alert] shrink-0 size-3 shrink-0"></span>
        <span>Feet are not an officially supported length unit.</span>
        <Button
          size="xs"
          variant="outline"
          disabled={!appState.osmUser.loggedIn}
          title={appState.osmUser.loggedIn ? "Rewrite the OSM length in meters" : "Log in to edit OSM tags"}
          onclick={rewriteFeetAsMeters}>Rewrite as meters</Button
        >
      </div>
    {/if}
  </div>
{/if}
