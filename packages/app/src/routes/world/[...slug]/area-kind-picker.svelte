<script lang="ts">
  import * as Popover from "#components/ui/popover/index.js";
  import { Button } from "#components/ui/button/index.js";
  import { getAppState } from "#lib/data/app-state.js";
  import { getAreaKindLabel } from "#lib/data/parse/diagnostics.js";
  import type { OsmFeature } from "osm-api";

  let { feature, featureSlug }: { feature: OsmFeature; featureSlug: string } = $props();
  const appState = getAppState();
  const current = $derived(getAreaKindLabel(feature));
  const options = [
    ["area", "Area"],
    ["crag", "Crag"],
    ["boulder", "Boulder"],
  ] as const;

  function select(value: string) {
    if (!appState.osmUser.loggedIn) return;
    appState.setTag(featureSlug, "climbing", value);
  }
</script>

<Popover.Root>
  <Popover.Trigger
    class="cursor-pointer rounded bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
    aria-label="Area type: {current}"
  >
    {current}
  </Popover.Trigger>
  <Popover.Content class="w-40 p-2">
    {#if appState.osmUser.loggedIn}
      <div class="flex flex-col gap-0.5" role="listbox" aria-label="Area type">
        {#each options as [value, label] (value)}
          <Button
            variant={label === current ? "secondary" : "ghost"}
            size="sm"
            class="justify-between px-2 font-normal"
            role="option"
            aria-selected={label === current}
            onclick={() => select(value)}
          >
            {label}
            {#if label === current}
              <span class="icon-[lucide--check] size-3.5" aria-hidden="true"></span>
            {/if}
          </Button>
        {/each}
      </div>
    {:else}
      <p class="px-1 py-0.5 text-xs text-muted-foreground">
        Log in to change this area type.
      </p>
    {/if}
  </Popover.Content>
</Popover.Root>
