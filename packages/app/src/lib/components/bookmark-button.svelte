<script lang="ts">
  import { resolve } from "$app/paths";
  import { errorMessage } from "#lib/helpers/errors.js";
  import { Button } from "#components/ui/button/index.js";
  import * as Dialog from "#components/ui/dialog/index.js";
  import * as Popover from "#components/ui/popover/index.js";
  import { Checkbox } from "#components/ui/checkbox/index.js";
  import Input from "#components/ui/input/input.svelte";
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import { loginPrompt } from "#lib/data/login-prompt.svelte.js";
  import { cn } from "#lib/utils.js";
  import type { OsmFeature } from "osm-api";

  let {
    feature,
    labelled = false,
    class: className,
  }: {
    feature: OsmFeature;
    /** Show the "To-do"/"On to-do list" label next to the icon */
    labelled?: boolean;
    class?: string;
  } = $props();

  let open = $state(false);
  let busy = $state(false);
  let error = $state<string>();
  let newListOpen = $state(false);
  let newListName = $state("");

  const starred = $derived(atproto.isStarred(feature));

  function listContains(list: (typeof atproto.lists)[number]): boolean {
    return list.items.some((item) => item.type === feature.type && item.id === feature.id);
  }

  async function onTriggerClick() {
    // Not connected: the click opens the shared Atmosphere login instead of the popup (issue #427)
    if (!atproto.configured) {
      loginPrompt.open("atproto");
      return;
    }
    // Always open the popup, even when already bookmarked (the popup then manages the lists).
    // Quick bookmark (like the quick tick): star it right away, the popup picks the lists
    open = true;
    if (starred) return;
    busy = true;
    error = undefined;
    try {
      await atproto.toggleStar(feature);
    } catch (e) {
      error = errorMessage(e, "Could not update bookmark");
    } finally {
      busy = false;
    }
  }

  async function toggleStar() {
    error = undefined;
    busy = true;
    try {
      await atproto.toggleStar(feature);
    } catch (e) {
      error = errorMessage(e, "Could not update bookmark");
    } finally {
      busy = false;
    }
  }

  async function toggleList(uri: string, checked: boolean) {
    const list = atproto.lists.find((l) => l.uri === uri);
    if (!list) return;
    error = undefined;
    try {
      if (checked !== listContains(list)) await atproto.toggleListItem(list, feature);
    } catch (e) {
      error = errorMessage(e, "Could not update the list");
    }
  }

  async function createList() {
    error = undefined;
    try {
      const list = await atproto.createList(newListName);
      await atproto.toggleListItem(list, feature);
      newListOpen = false;
      newListName = "";
    } catch (e) {
      error = errorMessage(e, "Could not create the list");
    }
  }
</script>

<Popover.Root bind:open>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        size={labelled ? "xs" : "icon-sm"}
        variant={starred ? "secondary" : "outline"}
        disabled={busy}
        onclick={onTriggerClick}
        class={cn(className)}
        title={atproto.configured
          ? starred
            ? "Edit the lists with this climb"
            : "Add this climb to your to-do list"
          : "Connect Atmosphere to add climbs to your to-do list"}
        aria-label={atproto.configured
          ? starred
            ? "Edit the lists with this climb"
            : "Add this climb to your to-do list"
          : "Connect Atmosphere to add climbs to your to-do list"}
      >
        <span class="icon-[lucide--bookmark] shrink-0 size-4" class:text-amber-500={starred}></span>
        {#if labelled}{starred ? "On to-do list" : "To-do"}{/if}
      </Button>
    {/snippet}
  </Popover.Trigger>

  <Popover.Content class="w-72" side="bottom" align="end">
    {#if atproto.configured}
      <div class="flex flex-col gap-2.5">
        <p class="text-sm font-semibold">Lists with this climb</p>

        {#if error}
          <p class="text-xs text-destructive">{error}</p>
        {/if}

        <!-- Named bookmark lists (issue #382): pick which ones include this climb, with a visible
             checkbox per list (issue #667). Items are referenced by OSM id: each list record embeds
             {type, id} refs, not the record ids of the ticks. The plain bookmark itself acts as the
             "default" list: a climb is ticked there whenever it is bookmarked. -->
        <div class="flex flex-col">
          <label
            class={`flex w-full items-center gap-2 rounded px-1 py-0.5 text-start text-sm hover:bg-muted/50 ${busy ? "pointer-events-none opacity-50" : ""}`}
          >
            <Checkbox checked={starred} disabled={busy} onCheckedChange={() => void toggleStar()} />
            <span class="min-w-0 truncate">Default</span>
          </label>
          {#each atproto.lists as list (list.uri ?? list.createdAt ?? list.name)}
            <label
              class={`flex w-full items-center gap-2 rounded px-1 py-0.5 text-start text-sm hover:bg-muted/50 ${busy || !list.uri ? "pointer-events-none opacity-50" : ""}`}
            >
              <Checkbox
                checked={listContains(list)}
                disabled={busy || !list.uri}
                onCheckedChange={(checked) => list.uri && void toggleList(list.uri, checked)}
              />
              <span class="min-w-0 truncate">{list.name}</span>
            </label>
          {/each}
          {#if !atproto.lists.some((l) => listContains(l))}
            <p class="px-1 py-0.5 text-xs text-muted-foreground">Not part of a list yet.</p>
          {/if}
        </div>

        <div class="flex items-center justify-between gap-2 border-t pt-2">
          <a href={resolve("/settings/logbook")} class="text-xs text-primary hover:underline">See all lists</a>
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onclick={() => {
              newListName = "";
              newListOpen = true;
            }}
          >
            <span aria-hidden="true" class="icon-[lucide--plus] shrink-0 size-3.5"></span>
            New list
          </Button>
        </div>

        {#if starred}
          <!-- The bookmark itself is removed from here: the popup only manages the lists (issue #489) -->
          <Button
            size="xs"
            variant="outline"
            class="self-start text-destructive hover:text-destructive"
            disabled={busy}
            onclick={() => void toggleStar().then(() => (open = false))}
          >
            <span aria-hidden="true" class="icon-[lucide--trash-2] shrink-0 size-3.5"></span>
            Remove bookmark
          </Button>
        {/if}
      </div>
    {/if}
  </Popover.Content>
</Popover.Root>

<Dialog.Dialog bind:open={newListOpen}>
  <Dialog.DialogContent class="sm:max-w-xs">
    <Dialog.DialogHeader>
      <Dialog.DialogTitle>New bookmark list</Dialog.DialogTitle>
      <Dialog.DialogDescription>Group climbs in a named list, like "Summer vacation 2027".</Dialog.DialogDescription>
    </Dialog.DialogHeader>
    <form
      class="flex flex-col gap-3"
      onsubmit={(e) => {
        e.preventDefault();
        void createList();
      }}
    >
      <Input bind:value={newListName} placeholder="List name" autofocus />
      <Button type="submit" size="sm" disabled={!newListName.trim()}>Create list</Button>
    </form>
  </Dialog.DialogContent>
</Dialog.Dialog>
