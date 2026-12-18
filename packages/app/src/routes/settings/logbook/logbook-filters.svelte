<script lang="ts">
  /**
   * The tick filter dialog, shown above the ticks list (issue #621): the filters of the charts
   * (period, weekday, ascent, outcome, style) are editable here directly, plus the unrated and
   * not-matched-to-OSM toggles. The "ticked" filter of the map search makes no sense here — the
   * list only holds ticks — so it does not exist in this dialog.
   */
  import * as Popover from "#components/ui/popover/index.js";
  import { Button } from "#components/ui/button/index.js";
  import { Input } from "#components/ui/input/index.js";
  import { Select } from "#components/ui/select/index.js";
  import { STAT_STYLE_LABELS } from "@bloknote/osm-climbing";
  import { logbookFilterLabel, type LogbookFilter } from "./logbook-filter.js";

  let { filter, onapply }: { filter?: LogbookFilter; onapply: (filter: LogbookFilter | undefined) => void } = $props();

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

  function applyRange() {
    if (since && until) onapply({ kind: "range", value: `${since}/${until}` });
    else onapply(undefined);
  }
</script>

<Popover.Root bind:open>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button {...props} size="xs" variant={filter ? "default" : "outline"}>
        <span class="icon-[lucide--filter] shrink-0 size-3.5"></span>
        {#if filter}
          {logbookFilterLabel(filter)}
        {:else}
          Filters
        {/if}
        {#if filter}
          <span class="icon-[lucide--x] shrink-0 size-3" aria-hidden="true"></span>
        {/if}
      </Button>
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
          onapply(v ? { kind: "weekday", value: v } : undefined);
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
          onapply(v ? { kind: "ascent", value: v } : undefined);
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
          onapply(v ? { kind: "outcome", value: v } : undefined);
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
          onapply(v ? { kind: "style", value: v } : undefined);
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
          onchange={() => onapply(filter?.kind === "unrated" ? undefined : { kind: "unrated", value: "1" })}
        />
        Only climbs without a star rating
      </label>
      <label class="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          class="size-4 accent-primary"
          checked={filter?.kind === "unmatched"}
          onchange={() => onapply(filter?.kind === "unmatched" ? undefined : { kind: "unmatched", value: "1" })}
        />
        Only logs not matched to OSM
      </label>
    </div>

    {#if filter}
      <Button size="xs" variant="ghost" class="text-destructive hover:text-destructive" onclick={() => onapply(undefined)}>
        <span class="icon-[lucide--x] size-3.5"></span>
        Clear the filter
      </Button>
    {/if}
  </Popover.Content>
</Popover.Root>
