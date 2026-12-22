<script lang="ts">
  /**
   * The logbook filter dialog (issue #621), rebuilt as the same dialog as the world search
   * (issue #757): the shared dialog layout targets the filters of the current page — here the
   * logbook ones. Several criteria compose into one "search" filter; sub-filters the dialog does
   * not edit (chart clicks: bins, days, the map area) are carried over untouched. Opened from
   * the top sticky bar search (issue #752); without an `onapply` callback it reads and writes
   * the URL params directly.
   */
  import { goto } from "$app/navigation";
  import { untrack } from "svelte";
  import * as Dialog from "#components/ui/dialog/index.js";
  import * as DropdownMenu from "#components/ui/dropdown-menu/index.js";
  import { Button } from "#components/ui/button/index.js";
  import { Input } from "#components/ui/input/index.js";
  import { Select } from "#components/ui/select/index.js";
  import { STAT_STYLE_LABELS } from "@bloknote/osm-climbing";
  import {
    readLogbookFiltersFromParams,
    writeLogbookFilterToParams,
    type LogbookFilter,
  } from "./logbook-filter.js";

  let {
    filter,
    open = $bindable(false),
    onapply,
  }: {
    filter?: LogbookFilter;
    open?: boolean;
    /** When unset, the filter is written to the URL params directly (top-bar search, issue #752) */
    onapply?: (filter: LogbookFilter | undefined) => void;
  } = $props();

  // Draft fields, applied together on "Apply filters"
  let q = $state("");
  let styles = $state<string[]>([]);
  let since = $state("");
  let until = $state("");
  let weekday = $state("");
  let ascent = $state("");
  let outcome = $state("");
  let unrated = $state(false);
  let unmatched = $state(false);
  /** Sub-filters of the active filter without a field in this dialog, carried over on apply */
  let carried = $state<LogbookFilter[]>([]);

  const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const ASCENTS = ["redpoint", "onsight", "flash", "pinkpoint", "attempt", "bailed"];
  const OUTCOMES = [
    { value: "send", label: "Sends" },
    { value: "attempt", label: "Attempts" },
  ];
  const STYLES = Object.entries(STAT_STYLE_LABELS);

  const styleSummary = $derived(
    styles.length === 0
      ? "Any style"
      : styles.map((style) => STAT_STYLE_LABELS[style as keyof typeof STAT_STYLE_LABELS] ?? style).join(", "),
  );

  // Seeded from the active filter whenever the dialog opens, not while it is being edited
  $effect(() => {
    if (!open) return;
    // Everything is read inside untrack so the effect only depends on `open`: re-seeding on
    // every filter change would wipe the draft while the user is editing it (as in the world
    // search dialog)
    untrack(() => {
      const parts =
        filter?.kind === "search"
          ? readLogbookFiltersFromParams(new URLSearchParams(filter.value))
          : filter
            ? [filter]
            : [];
      q = parts.find((part) => part.kind === "text")?.value ?? "";
      styles = (parts.find((part) => part.kind === "style")?.value ?? "").split(",").filter(Boolean);
      const range = parts.find((part) => part.kind === "range")?.value.split("/") ?? [];
      since = range[0] ?? "";
      until = range[1] ?? "";
      weekday = parts.find((part) => part.kind === "weekday")?.value ?? "";
      ascent = parts.find((part) => part.kind === "ascent")?.value ?? "";
      outcome = parts.find((part) => part.kind === "outcome")?.value ?? "";
      unrated = parts.some((part) => part.kind === "unrated");
      unmatched = parts.some((part) => part.kind === "unmatched");
      // Chart-click filters (bins, days, map area, length, rated) have no field here: they
      // survive an apply so the dialog refines the active filter instead of replacing it
      carried = parts.filter((part) =>
        !["text", "style", "range", "weekday", "ascent", "outcome", "unrated", "unmatched"].includes(part.kind),
      );
    });
  });

  function apply(next: LogbookFilter | undefined) {
    open = false;
    if (onapply) {
      onapply(next);
      return;
    }
    // The URL stays the single source of truth (issue #407): a shallow goto updates the params
    // without reloading, like the logbook page's own filter writes. Pushed, not replaced, so
    // the browser back arrow restores the previous filter (issue #761)
    const target = new URL(window.location.href);
    writeLogbookFilterToParams(next, target);
    void goto(target, { shallow: true });
  }

  /** Composes the draft fields with the carried-over criteria into the target URL params */
  function draftParams(target: URL) {
    writeLogbookFilterToParams(undefined, target);
    for (const part of carried) writeLogbookFilterToParams(part, target);
    if (q.trim()) target.searchParams.set("q", q.trim());
    if (styles.length > 0) target.searchParams.set("styles", styles.join(","));
    if (since && until) {
      target.searchParams.set("since", since);
      target.searchParams.set("until", until);
    }
    if (weekday) target.searchParams.set("weekday", weekday);
    if (ascent) target.searchParams.set("ascent", ascent);
    if (outcome) target.searchParams.set("outcome", outcome);
    if (unrated) target.searchParams.set("unrated", "1");
    if (unmatched) target.searchParams.set("unmatched", "1");
  }

  /** Rebuilds the filter from written params: one criterion stays single, several compose */
  function filterFromParams(params: Pick<URLSearchParams, "get">): LogbookFilter | undefined {
    const parts = readLogbookFiltersFromParams(params);
    if (parts.length === 0) return undefined;
    return parts.length === 1 ? parts[0] : { kind: "search", value: new URLSearchParams(params as URLSearchParams).toString() };
  }

  function applyDrafts() {
    const target = new URL(window.location.href);
    draftParams(target);
    apply(filterFromParams(target.searchParams));
  }

  function clearFilter() {
    apply(undefined);
  }
</script>


<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
    <Dialog.Header>
      <Dialog.Title>Filter your logs</Dialog.Title>
      <Dialog.Description>Search and filter your logbook entries.</Dialog.Description>
    </Dialog.Header>

    <div class="flex flex-col gap-5 text-sm">
      <Input placeholder="Name or comment..." aria-label="Search by name or comment" bind:value={q} />

      <section class="flex flex-col gap-2">
        <p class="text-xs font-semibold uppercase text-muted-foreground">Climbing style</p>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger>
            {#snippet child({ props })}
              <Button {...props} variant="outline" size="sm" class="justify-between">
                {styleSummary}
                <span class="icon-[lucide--chevron-down] shrink-0 size-4"></span>
              </Button>
            {/snippet}
          </DropdownMenu.Trigger>
          <DropdownMenu.Content class="w-48">
            <DropdownMenu.CheckboxGroup bind:value={styles}>
              {#each STYLES as [style, label] (style)}
                <DropdownMenu.CheckboxItem value={style} closeOnSelect={false}>
                  {label}
                </DropdownMenu.CheckboxItem>
              {/each}
            </DropdownMenu.CheckboxGroup>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      </section>

      <section class="flex flex-col gap-2">
        <p class="text-xs font-semibold uppercase text-muted-foreground">Filters</p>
        <div class="flex flex-col gap-1">
          <p class="text-xs text-muted-foreground">Climbed between</p>
          <div class="flex items-center gap-1.5">
            <Input type="date" class="h-8 flex-1" aria-label="Since" bind:value={since} />
            <span class="text-xs text-muted-foreground">→</span>
            <Input type="date" class="h-8 flex-1" aria-label="Until" bind:value={until} />
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <Select
            aria-label="Weekday"
            class="h-8 w-auto"
            value={weekday}
            onchange={(e) => (weekday = (e.target as HTMLSelectElement).value)}
          >
            <option value="">Any day</option>
            {#each WEEKDAYS as day, index (day)}
              <option value={String(index)}>{day}</option>
            {/each}
          </Select>
          <Select
            aria-label="Ascent style"
            class="h-8 w-auto capitalize"
            value={ascent}
            onchange={(e) => (ascent = (e.target as HTMLSelectElement).value)}
          >
            <option value="">Any ascent</option>
            {#each ASCENTS as name (name)}
              <option value={name}>{name}</option>
            {/each}
          </Select>
          <Select
            aria-label="Outcome"
            class="h-8 w-auto"
            value={outcome}
            onchange={(e) => (outcome = (e.target as HTMLSelectElement).value)}
          >
            <option value="">Sends and attempts</option>
            {#each OUTCOMES as entry (entry.value)}
              <option value={entry.value}>{entry.label}</option>
            {/each}
          </Select>
        </div>

        <div class="flex flex-col gap-1.5">
          <label class="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              class="size-4 accent-primary"
              checked={unrated}
              onchange={() => (unrated = !unrated)}
            />
            Only climbs without a star rating
          </label>
          <label class="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              class="size-4 accent-primary"
              checked={unmatched}
              onchange={() => (unmatched = !unmatched)}
            />
            Only logs not on the map
          </label>
        </div>
      </section>
    </div>

    <Dialog.Footer>
      <Button variant="ghost" onclick={clearFilter}>
        <span class="icon-[lucide--x] size-4" aria-hidden="true"></span>
        Clear
      </Button>
      <Button onclick={applyDrafts}>
        <span class="icon-[lucide--search] size-4" aria-hidden="true"></span>
        Apply filters
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
