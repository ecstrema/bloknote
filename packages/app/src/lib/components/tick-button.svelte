<script lang="ts">
  import { resolve } from "$app/paths";
  import { errorMessage } from "#lib/helpers/errors.js";
  import { onMount } from "svelte";
  import { ascentFromStyle, type TickStyle } from "@bloknote/common";
  import type { OsmFeature } from "osm-api";
  import { Button } from "#components/ui/button/index.js";
  import { Input } from "#components/ui/input/index.js";
  import { Select } from "#components/ui/select/index.js";
  import * as Popover from "#components/ui/popover/index.js";
  import {
    atproto,
    sameElementRef,
    type LocalTickEntry,
  } from "#lib/data/network/atproto.svelte.js";
  import PendingSyncBadge from "#lib/components/pending-sync-badge.svelte";
  import { loginPrompt } from "#lib/data/login-prompt.svelte.js";
  import { cn } from "#lib/utils.js";
  import { getBrowserUrl } from "#lib/helpers/url.js";

  let {
    feature,
    class: className,
    /** Which side of the button the popup opens on: the area children table passes "left" so
     * the popup no longer covers the rows underneath (issue #451) */
    side = "bottom",
  }: {
    feature: OsmFeature;
    class?: string;
    side?: "top" | "bottom" | "left" | "right";
  } = $props();

  let resumeTicking = $state(false);
  let open = $state(false);
  let busy = $state(false);
  let error = $state<string>();
  let resumed = $state(false);
  /** The tick currently expanded into the edit form: exactly one at a time (issue #282) */
  let expandedId = $state<string>();
  /** Edit fields of the expanded tick, reset whenever the expansion changes */
  let style = $state<TickStyle | "">("");
  let comment = $state("");

  const ref = $derived({ type: feature.type, id: feature.id });
  const routeTicks = $derived(
    atproto.ticks.filter((t) => sameElementRef(t.subject, ref)),
  );

  onMount(() => {
    resumeTicking = getBrowserUrl().searchParams.has("ticking");
    open = resumeTicking;
  });

  $effect(() => {
    if (
      !resumeTicking ||
      resumed ||
      atproto.initializing ||
      !atproto.configured ||
      routeTicks.length > 0
    )
      return;
    resumed = true;
    void onAddTick();
  });

  $effect(() => {
    // Reset the edit form to the expanded tick's values each time the popup opens or the
    // expansion (or the ticks themselves) changes
    if (!open) return;
    if (!expandedId && routeTicks.length > 0)
      expandedId = routeTicks[0]!.localId;
    const entry = routeTicks.find((t) => t.localId === expandedId);
    if (!entry) return;
    error = undefined;
    comment = entry.comment ?? "";
    // Empty value shows the "No style / not known" placeholder instead of an empty dropdown (issue #293)
    style =
      entry.sendStyle ?? (entry.attemptStyle as TickStyle | undefined) ?? "";
  });

  function expand(entry: LocalTickEntry) {
    expandedId = entry.localId;
    error = undefined;
    comment = entry.comment ?? "";
    style =
      entry.sendStyle ?? (entry.attemptStyle as TickStyle | undefined) ?? "";
  }

  async function onTriggerClick() {
    // Not connected: the click opens the shared screen-center login dialog instead of the popup,
    // like the bookmark button (issue #462)
    if (!atproto.configured) {
      loginPrompt.open("atproto");
      return;
    }
    // Always open the popup, even when the climb is already ticked (the popup then edits the logs)
    open = true;
    if (routeTicks.length > 0) return;
    // Quick tick (issue #253): tick it right away as a redpoint send by default (issue #450),
    // then let the popup change the details
    busy = true;
    error = undefined;
    try {
      await atproto.addQuickTick(feature, ascentFromStyle("redpoint"));
    } catch (e) {
      error = errorMessage(e, "Could not save the log");
    } finally {
      busy = false;
    }
  }

  /** Adds another tick of the same climb (e.g. a toprope first, then a lead, issue #253) */
  async function onAddTick() {
    busy = true;
    error = undefined;
    try {
      const entry = await atproto.addQuickTick(
        feature,
        ascentFromStyle("redpoint"),
      );
      expand(entry);
    } catch (e) {
      error = errorMessage(e, "Could not save the log");
    } finally {
      busy = false;
    }
  }

  async function update(
    entry: LocalTickEntry,
    patch: Parameters<typeof atproto.updateTick>[1],
  ) {
    error = undefined;
    busy = true;
    try {
      await atproto.updateTick(entry, patch);
    } catch (e) {
      error = errorMessage(e, "Could not update the log");
    } finally {
      busy = false;
    }
  }

  async function onDelete(entry: LocalTickEntry) {
    error = undefined;
    busy = true;
    try {
      await atproto.deleteTick(entry);
    } catch (e) {
      error = errorMessage(e, "Could not delete the log");
    } finally {
      busy = false;
    }
  }

  async function onDeleteTicks() {
    error = undefined;
    busy = true;
    try {
      for (const entry of routeTicks) await atproto.deleteTick(entry);
      open = false;
    } catch (e) {
      error = errorMessage(e, "Could not delete the log");
    } finally {
      busy = false;
    }
  }
</script>

<Popover.Root bind:open>
  <Popover.Trigger>
    {#snippet child({ props })}
      {@const title = atproto.configured
        ? routeTicks.length > 0
          ? "Edit your logs"
          : "Log this climb"
        : "Connect Atmosphere to log climbs"}
      <Button
        {...props}
        size="icon-sm"
        variant={routeTicks.length > 0 ? "secondary" : "outline"}
        disabled={busy}
        onclick={onTriggerClick}
        class={cn(className)}
        {title}
        aria-label={title}
      >
        <span
          class={cn(
            "icon-[lucide--check] shrink-0 size-4",
            routeTicks.length > 0
              ? "text-emerald-600 dark:text-emerald-400"
              : "text-muted-foreground",
          )}
        ></span>
      </Button>
    {/snippet}
  </Popover.Trigger>

  <Popover.Content class="w-72" {side} align="end">
    {#if atproto.configured}
      <div class="flex flex-col gap-2.5">
        <!-- No need for a (1) when there is just one tick (issue #253) -->
        <p class="text-sm font-semibold">
          {routeTicks.length > 1
            ? `Your logs (${routeTicks.length})`
            : "Your logs"}
        </p>

        {#if error}
          <p class="text-xs text-destructive">{error}</p>
        {/if}

        {#snippet tickForm(entry: LocalTickEntry)}
          <div class="flex flex-wrap items-center gap-2">
            <Select
              aria-label="Ascent style"
              class="h-7 w-auto py-0 text-xs"
              bind:value={style}
              onchange={() =>
                void update(entry, {
                  ascent: style ? ascentFromStyle(style) : null,
                })}
            >
              <!-- Empty value shows the "No style / not known" placeholder instead of an empty dropdown (issue #293, #482) -->
              <option value="">No style / not known</option>
              <!-- @wc-context: Ascent style group: a successful climb (a send) -->
              <optgroup label="Send">
                <option value="redpoint">Redpoint</option>
                <option value="onsight">Onsight</option>
                <option value="flash">Flash</option>
                <option value="pinkpoint">Pinkpoint</option>
              </optgroup>
              <!-- @wc-context: Ascent style group: an attempt that may not have reached the top -->
              <optgroup label="Attempt">
                <option value="hangdog">Hangdog</option>
                <option value="bailed">Bailed</option>
              </optgroup>
            </Select>

            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              title={entry.climbedAt
                ? "Change the date"
                : "Set the date to today"}
              onclick={() =>
                void update(entry, { climbedAt: new Date().toISOString() })}
            >
              <span
                aria-hidden="true"
                class="icon-[lucide--calendar] shrink-0 size-3.5"
              ></span>
              {entry.climbedAt
                ? new Date(entry.climbedAt).toLocaleDateString()
                : "Date"}
            </Button>
            {#if entry.climbedAt}
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={busy}
                title="Remove the date"
                aria-label="Remove the date"
                onclick={() => void update(entry, { climbedAt: null })}
              >
                <span
                  aria-hidden="true"
                  class="icon-[lucide--x] shrink-0 size-3.5"
                ></span>
              </Button>
            {/if}
          </div>

          <Input
            aria-label="Ascent note"
            placeholder="Ascent note (optional)"
            value={comment}
            onchange={(e) =>
              void update(entry, { comment: e.currentTarget.value })}
          />

          {#if !entry.uri}
            <PendingSyncBadge />
          {/if}
        {/snippet}

        <!-- Any tick can be edited: clicking a collapsed row expands it and unexpands the others (issue #282) -->
        {#each routeTicks as entry (entry.localId)}
          {#if entry.localId === expandedId}
            {@render tickForm(entry)}
          {:else}
            <div class="flex items-center gap-1 rounded border p-1.5 text-xs">
              <button
                type="button"
                class="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-start hover:bg-muted/50"
                title="Edit this log"
                onclick={() => expand(entry)}
              >
                <span
                  class="rounded bg-muted px-1.5 py-0.5 font-medium capitalize"
                >
                  {entry.sendStyle ??
                    entry.attemptStyle ??
                    entry.outcome ??
                    "log"}
                </span>
                {#if entry.climbedAt}
                  <span class="text-muted-foreground">
                    {new Date(entry.climbedAt).toLocaleDateString()}
                  </span>
                {/if}
                {#if entry.comment}
                  <span class="min-w-0 truncate">{entry.comment}</span>
                {/if}
                {#if !entry.uri}
                  <PendingSyncBadge />
                {/if}
              </button>
              <button
                type="button"
                class="shrink-0 self-center text-muted-foreground hover:text-destructive"
                title="Delete log"
                aria-label="Delete log"
                disabled={busy}
                onclick={() => void onDelete(entry)}
              >
                <span
                  aria-hidden="true"
                  class="icon-[lucide--trash-2] shrink-0 size-3.5"
                ></span>
              </button>
            </div>
          {/if}
        {/each}

        <div class="flex items-center justify-between gap-2 border-t pt-2">
          <a
            href={resolve("/settings/logbook")}
            class="text-xs text-primary hover:underline"
          >
            See all logs
          </a>
          <div class="flex items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onclick={onAddTick}
            >
              <span
                aria-hidden="true"
                class="icon-[lucide--plus] shrink-0 size-3.5"
              ></span>
              Add log
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onclick={onDeleteTicks}
            >
              <span
                aria-hidden="true"
                class="icon-[lucide--trash-2] shrink-0 size-3.5"
              ></span>
              Delete {routeTicks.length === 1
                ? "log"
                : `all ${routeTicks.length} logs`}
            </Button>
          </div>
        </div>
      </div>
    {/if}
  </Popover.Content>
</Popover.Root>
