<script lang="ts">
  /**
   * The tick filter dialog (issue #621): the filters of the charts (period, weekday, ascent,
   * outcome, style) are editable here directly, plus the unrated and not-matched-to-OSM toggles.
   * The "ticked" filter of the map search makes no sense here — the list only holds ticks — so it
   * does not exist in this dialog. Shown as a pill in the top sticky bar like the world search
   * indicator (issue #747); without an `onapply` callback it reads and writes the URL params
   * directly, so the same component can live in the app shell.
   */
  import { goto } from "$app/navigation";
  import * as Popover from "#components/ui/popover/index.js";
  import { Button } from "#components/ui/button/index.js";
  import { Input } from "#components/ui/input/index.js";
  import { Select } from "#components/ui/select/index.js";
  import { STAT_STYLE_LABELS } from "@bloknote/osm-climbing";
  import { logbookFilterLabel, writeLogbookFilterToParams, type LogbookFilter } from "./logbook-filter.js";

  let {
    filter,
    onapply,
  }: {
    filter?: LogbookFilter;
    /** When unset, the filter is written to the URL params directly (top-bar pill, issue #747) */
    onapply?: (filter: LogbookFilter | undefined) => void;
  } = $props();

  let open = $state(false);

  // Draft date range, applied as a "range" filter. Seeded from the active filter when opened.
  let since = $state("");
  let until = $state("");

  const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const ASCENTS = ["redpoint", "onsight", "flash", "pinkpoint", "hangdog", "bailed"];
  const OUTCOMES = [
    { value: "send", label: "Sends" },
    { value: "attempt", label: "Attempts" },
  ];
  const STYLES = Object.entries(STAT_STYLE_LABELS);

  $effect(() => {
    if (!open) return;
    const [start = "", end = ""] = filter?.kind === "range" ? filter.value.split("/") : ["", ""];
    since = start;
    until = end;
  });

  function apply(next: LogbookFilter | undefined) {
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

  function applyRange() {
    if (since && until) apply({ kind: "range", value: `${since}/${until}` });
    else apply(undefined);
  }
</script>

<Popover.Root bind:open>
  <Popover.Trigger>
    {#snippet child({ props })}
      <button
        {...props}
        type="button"
        class="flex h-8 shrink-0 items-center gap-1 rounded-full bg-secondary pr-1 pl-2.5 text-sm text-secondary-foreground"
        title="Filter your logs"
      >
        <span class="icon-[lucide--filter] shrink-0 size-4 {filter ? 'text-amber-500' : ''}"></span>
        <span class="max-w-48 truncate">{filter ? logbookFilterLabel(filter) : "Filters"}</span>
        {#if filter}
          <!-- Clicking the x clears the filter without opening the dialog (issue #747) -->
          <span
            role="button"
            tabindex="0"
            class="shrink-0 rounded-full p-1 transition-colors hover:bg-secondary/80"
            title="Clear the active filter"
            aria-label="Clear the active filter"
            onclick={(event) => {
              event.stopPropagation();
              event.preventDefault();
              apply(undefined);
            }}
            onkeydown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.stopPropagation();
                event.preventDefault();
                apply(undefined);
              }
            }}
          >
            <span class="icon-[lucide--x] size-3.5"></span>
          </span>
        {/if}
      </button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content class="w-72 space-y-3 text-sm" align="start">
    <p class="text-xs font-semibold uppercase text-muted-foreground">Filter your logs</p>

    <div class="flex flex-col gap-1">
      <p class="text-xs text-muted-foreground">Climbed between</p>
      <div class="flex items-center gap-1.5">
        <Input type="date" class="h-8 flex-1" aria-label="Since" bind:value={since} />
        <span class="text-xs text-muted-foreground">→</span>
        <Input type="date" class="h-8 flex-1" aria-label="Until" bind:value={until} />
      </div>
      <Button size="xs" variant="outline" onclick={applyRange} disabled={!since && !until}>
        Apply dates
      </Button>
    </div>

    <div class="flex flex-col gap-1">
      <p class="text-xs text-muted-foreground">Weekday</p>
      <Select
        aria-label="Weekday"
        class="h-8 w-full"
        value={filter?.kind === "weekday" ? filter.value : ""}
        onchange={(e) => {
          const v = (e.target as HTMLSelectElement).value;
          apply(v ? { kind: "weekday", value: v } : undefined);
        }}
      >
        <option value="">Any day</option>
        {#each WEEKDAYS as day, index (day)}
          <option value={String(index)}>{day}</option>
        {/each}
      </Select>
    </div>

    <div class="flex flex-col gap-1">
      <p class="text-xs text-muted-foreground">Ascent style</p>
      <Select
        aria-label="Ascent style"
        class="h-8 w-full capitalize"
        value={filter?.kind === "ascent" ? filter.value : ""}
        onchange={(e) => {
          const v = (e.target as HTMLSelectElement).value;
          apply(v ? { kind: "ascent", value: v } : undefined);
        }}
      >
        <option value="">Any ascent</option>
        {#each ASCENTS as ascent (ascent)}
          <option value={ascent}>{ascent}</option>
        {/each}
      </Select>
    </div>

    <div class="flex flex-col gap-1">
      <p class="text-xs text-muted-foreground">Outcome</p>
      <Select
        aria-label="Outcome"
        class="h-8 w-full"
        value={filter?.kind === "outcome" ? filter.value : ""}
        onchange={(e) => {
          const v = (e.target as HTMLSelectElement).value;
          apply(v ? { kind: "outcome", value: v } : undefined);
        }}
      >
        <option value="">Sends and attempts</option>
        {#each OUTCOMES as outcome (outcome.value)}
          <option value={outcome.value}>{outcome.label}</option>
        {/each}
      </Select>
    </div>

    <div class="flex flex-col gap-1">
      <p class="text-xs text-muted-foreground">Climbing style</p>
      <Select
        aria-label="Climbing style"
        class="h-8 w-full"
        value={filter?.kind === "style" ? filter.value : ""}
        onchange={(e) => {
          const v = (e.target as HTMLSelectElement).value;
          apply(v ? { kind: "style", value: v } : undefined);
        }}
      >
        <option value="">Any style</option>
        {#each STYLES as [style, label] (style)}
          <option value={style}>{label}</option>
        {/each}
      </Select>
    </div>

    <div class="flex flex-col gap-1.5">
      <label class="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          class="size-4 accent-primary"
          checked={filter?.kind === "unrated"}
          onchange={() => apply(filter?.kind === "unrated" ? undefined : { kind: "unrated", value: "1" })}
        />
        Only climbs without a star rating
      </label>
      <label class="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          class="size-4 accent-primary"
          checked={filter?.kind === "unmatched"}
          onchange={() => apply(filter?.kind === "unmatched" ? undefined : { kind: "unmatched", value: "1" })}
        />
        Only logs not on the map
      </label>
    </div>

    {#if filter}
      <Button size="xs" variant="ghost" class="text-destructive hover:text-destructive" onclick={() => apply(undefined)}>
        <span class="icon-[lucide--x] size-3.5"></span>
        Clear the filter
      </Button>
    {/if}
  </Popover.Content>
</Popover.Root>
