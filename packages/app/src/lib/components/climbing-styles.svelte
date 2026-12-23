<script lang="ts">
  import type { Key, OsmFeature } from "osm-api";
  import { getAppState } from "#lib/data/app-state.js";
  import {
    getClimbingStyles,
    isMultipitchRoute,
    isViaFerrata,
  } from "@bloknote/osm-climbing";
  import { climbingStylePatch, STYLE_OPTIONS } from "#lib/helpers/climbing-style.js";
  import * as Popover from "#components/ui/popover/index.js";
  import { Button } from "#components/ui/button/index.js";
  import { Input } from "#components/ui/input/index.js";
  import { featureToType } from "#lib/data/parse/data.js";
  import { cn } from "#lib/utils.js";

  let {
    feature,
    featureSlug,
    editable = false,
    onpatch,
    defaultStyle,
  }: {
    feature: OsmFeature;
    featureSlug?: string;
    editable?: boolean;
    onpatch?: (patch: { set?: Partial<Record<Key, string>>; remove?: Key[] }) => void;
    /** Style shown when the tags carry no explicit one: the route's resolved style (sport by default) */
    defaultStyle?: string;
  } = $props();
  const appState = getAppState();

  const viaFerrata = $derived(feature.tags ? isViaFerrata(feature.tags) : false);
  const mixedRock = $derived(
    featureToType(feature) === "route" &&
      feature.tags?.["climbing:sport"] === "yes" &&
      feature.tags?.["climbing:trad"] === "yes",
  );
  const styles = $derived.by(() => {
    if (viaFerrata) return [{ key: "viaferrata", label: "Via ferrata", count: undefined }];
    const current = feature.tags ? getClimbingStyles(feature.tags) : [];
    if (!mixedRock) return current;
    return [
      ...current.filter(({ key }) => key !== "sport" && key !== "trad"),
      { key: "mixedrock", label: "Mixed rock", count: undefined },
    ];
  });
  const canEdit = $derived(editable && !!featureSlug && !!appState.osmUser.loggedIn);

  /** The style assumed when the tags carry no explicit one: shown as the chip and preselected */
  const defaultKey = $derived(
    defaultStyle && STYLE_OPTIONS.some(([key]) => key === defaultStyle) ? defaultStyle : undefined,
  );
  const selected = $derived(
    viaFerrata
      ? "viaferrata"
      : mixedRock
        ? "mixedrock"
        : (styles.find((s) => STYLE_OPTIONS.some(([key]) => key === s.key))?.key ?? defaultKey),
  );
  const isMultipitch = $derived(isMultipitchRoute(feature.tags));
  const rawPitches = $derived(feature.tags?.["climbing:pitches"]?.trim() ?? "");

  /** Replaces the primary climbing style in a single undoable step */
  function setStyle(styleKey: string) {
    if (!featureSlug) return;
    const patch = climbingStylePatch(feature.tags ?? {}, styleKey);
    if (onpatch) onpatch(patch);
    else appState.applyTagPatch(featureSlug, patch);
  }

  /** Toggles the multipitch flag, clearing the pitch count when the route is no longer one */
  function setMultipitch(multipitch: boolean) {
    if (!featureSlug) return;
    const patch: { set?: Partial<Record<Key, string>>; remove?: Key[] } = multipitch
      ? { set: { "climbing:multipitch": "yes" } }
      : { remove: ["climbing:multipitch", "climbing:pitches"] };
    if (onpatch) {
      onpatch(patch);
      return;
    }
    appState.applyTagPatch(featureSlug, patch);
  }

  function setPitches(input: string) {
    if (!featureSlug) return;
    const value = input.trim();
    if (value && !/^[1-9]\d*$/.test(value)) return;
    const patch: { set?: Partial<Record<Key, string>>; remove?: Key[] } = value
      ? { set: { "climbing:pitches": value } }
      : { remove: ["climbing:pitches"] };
    if (value && Number(value) > 1) patch.set!["climbing:multipitch"] = "yes";
    if (onpatch) onpatch(patch);
    else appState.applyTagPatch(featureSlug, patch);
  }
</script>

{#if canEdit}
  <Popover.Root>
    <!-- @wc-context: Climbing styles (sport, trad, boulder, ...) picked for a filter or a tick -->
    <Popover.Trigger
      class={cn(
        "cursor-pointer rounded-sm bg-muted px-1.5 py-0.5 text-sm hover:bg-accent focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-ring",
        styles.length === 0 && !defaultKey && "text-muted-foreground",
      )}
      aria-label="Climbing style"
    >
      {styles.map((s) => s.label).join(", ") || STYLE_OPTIONS.find(([key]) => key === selected)?.[1] || "Style"}
    </Popover.Trigger>
    <Popover.Content class="w-auto p-2">
      <div class="flex items-start gap-2">
        <div
          class="flex max-h-60 min-w-28 flex-col gap-0.5 overflow-y-auto pr-1"
          role="listbox"
          aria-label="Climbing styles"
        >
          {#each STYLE_OPTIONS as [key, label] (key)}
            <Button
              variant={key === selected ? "secondary" : "ghost"}
              size="sm"
              class="w-full justify-between px-2 font-normal"
              role="option"
              aria-selected={key === selected}
              onclick={() => setStyle(key)}
            >
              {label}
              {#if key === selected}
                <span class="icon-[lucide--check] shrink-0 size-3.5 text-muted-foreground"></span>
              {/if}
            </Button>
          {/each}
        </div>

        {#if selected && selected !== "boulder"}
          <div class="flex min-w-36 flex-col gap-1.5 border-l pl-2">
            {#if !isMultipitch}
              <Button variant="outline" size="sm" class="w-full justify-start" onclick={() => setMultipitch(true)}>
                Set as multipitch
              </Button>
            {:else}
              <label class="flex flex-col gap-1 text-xs text-muted-foreground">
                <!-- @wc-context: The number of rope pitches of a multi-pitch route -->
                Number of pitches
                <!-- svelte-ignore a11y_label_has_associated_control -->
                <Input
                  type="number"
                  min="1"
                  class="h-7 text-sm"
                  value={rawPitches}
                  placeholder="Pitches"
                  oninput={(event) => setPitches(event.currentTarget.value)}
                />
              </label>
              <Button
                variant="outline"
                size="sm"
                class="w-full justify-start"
                title="Remove the multipitch flag and pitch count"
                onclick={() => setMultipitch(false)}
              >
                Not a multipitch
              </Button>
            {/if}
          </div>
        {/if}
      </div>
    </Popover.Content>
  </Popover.Root>
{:else if styles.length > 0}
  <ul class="flex flex-wrap gap-1.5" aria-label="Climbing styles">
    {#each styles as style (style.key)}
      <li class="inline-flex items-center gap-1.5 rounded-sm border border-border px-2 py-1 text-xs font-medium">
        {style.label}
        {#if style.count !== undefined}
          <span class="text-muted-foreground">{style.count} {style.count === 1 ? "route" : "routes"}</span>
        {/if}
      </li>
    {/each}
  </ul>
{/if}
