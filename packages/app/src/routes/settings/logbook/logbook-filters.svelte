<script lang="ts">
  /**
   * The logbook filter dialog (issue #621), reusing the world search dialog completely (issue
   * #777): the same layout and criteria, targeting the logs — the log's route's type, image,
   * styles, grade range, length, place and tags all filter the logs like they filter the world
   * tree. The only difference is the "From your logbook" section: "Logged" is pre-ticked and
   * frozen at true, since every entry of the logbook is a log. The logbook-specific criteria
   * (climbed between, weekday, ascent, outcome, unrated, unmatched) stay under "Filters". Several
   * criteria compose into one "search" filter; sub-filters the dialog does not edit (chart clicks:
   * bins, days, the map area) are carried over untouched. Opened from the top sticky bar search
   * (issue #752); without an `onapply` callback it reads and writes the URL params directly.
   */
  import { goto } from "$app/navigation";
  import { untrack } from "svelte";
  import * as Dialog from "#components/ui/dialog/index.js";
  import * as DropdownMenu from "#components/ui/dropdown-menu/index.js";
  import { Button } from "#components/ui/button/index.js";
  import { Select } from "#components/ui/select/index.js";
  import Input from "#components/ui/input/input.svelte";
  import GradeSelect from "#components/grade/grade-select.svelte";
  import WithinPlaceInput from "#lib/components/shell/sidebar/within-place-input.svelte";
  import { PREMADE_FILTERS } from "#lib/components/shell/sidebar/search-premades.js";
  import type { PremadeFilterKind } from "#lib/components/shell/sidebar/search-state.svelte.js";
  import { formatTagFilter, parseTagFilter } from "#lib/data/db/tag-filter.js";
  import { settings } from "#lib/data/settings.svelte.js";
  import { getDefaultGradingScales } from "#lib/data/parse/region-grading.js";
  import { getScale } from "@bloknote/holy-grade";
  import { STAT_STYLE_LABELS } from "@bloknote/osm-climbing";
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import { loginPrompt } from "#lib/data/login-prompt.svelte.js";
  import {
    readLogbookFiltersFromParams,
    writeLogbookFilterToParams,
    writeLogbookFilterPart,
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
  let premades = $state<PremadeFilterKind[]>(["ticked"]);
  let types = $state<string[]>([]);
  let styles = $state<string[]>([]);
  let since = $state("");
  let until = $state("");
  let weekday = $state("");
  let ascent = $state("");
  let outcome = $state("");
  let unrated = $state(false);
  let unmatched = $state(false);
  let draftGradeText = $state({ min: "", max: "" });
  let draftLengthText = $state("");
  let draftLengthOp = $state<">=" | "<=" | "=">(">=");
  let withinSegments = $state<string[]>([]);
  let withinText = $state("");
  /** Sub-filters of the active filter without a field in this dialog, carried over on apply */
  let carried = $state<LogbookFilter[]>([]);

  const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const ASCENTS = ["redpoint", "onsight", "flash", "pinkpoint", "attempt", "bailed"];
  const OUTCOMES = [
    { value: "send", label: "Sends" },
    { value: "attempt", label: "Attempts" },
  ];
  const TYPES = [
    ["route", "Routes"],
    ["area", "Areas"],
    ["gym", "Gyms"],
  ] as const;
  const STYLES = Object.entries(STAT_STYLE_LABELS);

  /** The route scale of the grade pickers: the world default, no place context on the logbook */
  const gradeScale = getScale(getDefaultGradingScales("").route)!;

  /** "Has image" is a toggle on top of the tag filters: it owns the wikimedia_commons tag (issue #391) */
  const HAS_IMAGE_TAG = "wikimedia_commons";

  /**
   * Tag filter rows (issue #269): one row per filter with separate tag, comparison and value
   * fields, no "add" button. The last row stays empty and ready for a new query: typing in it
   * grows the list, blurring an untouched row removes it again.
   */
  interface TagRow {
    key: string;
    op: "!=" | ">=" | "<=" | "=" | ">" | "<" | "~";
    value: string;
  }
  const emptyRow = (): TagRow => ({ key: "", op: "=", value: "" });
  let tagRows = $state<TagRow[]>([emptyRow()]);

  /** Comparison operators of the row selects, in display order (issue #269) */
  const TAG_OPS: { value: TagRow["op"]; label: string }[] = [
    { value: "=", label: "=" },
    { value: "!=", label: "≠" },
    { value: "~", label: "contains" },
    { value: ">", label: ">" },
    { value: ">=", label: "≥" },
    { value: "<", label: "<" },
    { value: "<=", label: "≤" },
  ];

  const styleSummary = $derived(
    styles.length === 0
      ? "Any style"
      : styles.map((style) => STAT_STYLE_LABELS[style as keyof typeof STAT_STYLE_LABELS] ?? style).join(", "),
  );
  const hasImage = $derived(tagRows.some((row) => row.key.trim() === HAS_IMAGE_TAG));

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
      types = (parts.find((part) => part.kind === "types")?.value ?? "").split(",").filter(Boolean);
      const range = parts.find((part) => part.kind === "range")?.value.split("/") ?? [];
      since = range[0] ?? "";
      until = range[1] ?? "";
      weekday = parts.find((part) => part.kind === "weekday")?.value ?? "";
      ascent = parts.find((part) => part.kind === "ascent")?.value ?? "";
      outcome = parts.find((part) => part.kind === "outcome")?.value ?? "";
      unrated = parts.some((part) => part.kind === "unrated");
      unmatched = parts.some((part) => part.kind === "unmatched");
      draftGradeText = {
        min: parts.find((part) => part.kind === "grademin")?.value ?? "",
        max: parts.find((part) => part.kind === "grademax")?.value ?? "",
      };
      const lengthMatch = /^(>=|<=|=)?(.*)$/.exec(parts.find((part) => part.kind === "len")?.value ?? "");
      draftLengthOp = (lengthMatch?.[1] as typeof draftLengthOp | undefined) ?? ">=";
      draftLengthText = lengthMatch?.[2] ?? "";
      withinSegments = (parts.find((part) => part.kind === "within")?.value ?? "").split("/").filter(Boolean);
      withinText = "";
      const tags = parts
        .filter((part) => part.kind === "tag")
        .map((part) => parseTagFilter(part.value))
        .filter((tag) => !!tag);
      tagRows = [...tags.map((tag) => ({ key: tag!.key, op: tag!.op ?? "=", value: tag!.value })), emptyRow()];
      // The premades of the active filter; "Logged" is frozen at true on the logbook (issue #777)
      premades = [
        "ticked",
        ...(parts.some((part) => part.kind === "bookmarked") ? (["bookmarked"] as const) : []),
        ...(parts.some((part) => part.kind === "rated") ? (["rated"] as const) : []),
        ...(parts.some((part) => part.kind === "commented") ? (["commented"] as const) : []),
      ];
      // Chart-click filters (bins, days, map area, length, grade) have no field here: they
      // survive an apply so the dialog refines the active filter instead of replacing it
      carried = parts.filter((part) =>
        ![
          "text",
          "style",
          "range",
          "weekday",
          "ascent",
          "outcome",
          "unrated",
          "unmatched",
          "types",
          "bookmarked",
          "commented",
          "rated",
          "grademin",
          "grademax",
          "len",
          "within",
          "tag",
        ].includes(part.kind),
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

  /** Pushes the filled rows into a plain tag list, keeping one empty row at the bottom */
  function syncTagRows(): string[] {
    const tags = tagRows
      .filter((row) => row.key.trim())
      .map((row) => formatTagFilter({ key: row.key.trim(), op: row.op, value: row.value.trim() }));
    const last = tagRows.at(-1);
    if (!last || last.key.trim() !== "" || last.value.trim() !== "")
      tagRows = [...tagRows, emptyRow()];
    return tags;
  }

  /** An empty row that is not the bottom "new query" row disappears when the user defocuses it */
  function onTagBlur(index: number) {
    const row = tagRows[index];
    if (!row || index === tagRows.length - 1) return;
    if (row.key.trim() === "" && row.value.trim() === "") {
      tagRows = tagRows.filter((_, i) => i !== index);
      syncTagRows();
    }
  }

  function removeTagRow(index: number) {
    tagRows = tagRows.filter((_, i) => i !== index);
    if (tagRows.length === 0) tagRows = [emptyRow()];
    syncTagRows();
  }

  /** The typed text (if any) becomes the last segment of the within place path */
  function commitWithin(): string {
    for (const segment of withinText.trim().split("/").filter(Boolean))
      withinSegments.push(segment);
    withinText = "";
    return withinSegments.join("/");
  }

  function togglePremade(kind: PremadeFilterKind) {
    // "Logged" is frozen at true: every entry of the logbook is a log (issue #777)
    if (kind === "ticked") return;
    premades = premades.includes(kind) ? premades.filter((k) => k !== kind) : [...premades, kind];
  }

  function toggleType(type: (typeof TYPES)[number][0]) {
    types = types.includes(type) ? types.filter((t) => t !== type) : [...types, type];
  }

  function toggleHasImage() {
    if (hasImage) tagRows = tagRows.filter((row) => row.key.trim() !== HAS_IMAGE_TAG);
    else tagRows = [...tagRows, { key: HAS_IMAGE_TAG, op: "=", value: "" }];
  }

  /** Composes the draft fields with the carried-over criteria into the target URL params */
  function draftParams(target: URL) {
    writeLogbookFilterToParams(undefined, target);
    for (const part of carried) writeLogbookFilterPart(part, target);
    if (q.trim()) target.searchParams.set("q", q.trim());
    if (styles.length > 0) target.searchParams.set("styles", styles.join(","));
    if (types.length > 0) target.searchParams.set("types", types.join(","));
    // "Logged" is implied: every entry of the logbook is a log (issue #777)
    const mine = premades.filter((kind) => kind !== "ticked");
    if (mine.length > 0) target.searchParams.set("mine", mine.join(","));
    if (draftGradeText.min.trim()) target.searchParams.set("gmin", draftGradeText.min.trim());
    if (draftGradeText.max.trim()) target.searchParams.set("gmax", draftGradeText.max.trim());
    if (draftLengthText.trim()) target.searchParams.set("len", `${draftLengthOp}${draftLengthText.trim()}`);
    const within = commitWithin();
    if (within) target.searchParams.set("within", within);
    const tags = syncTagRows();
    if (tags.length > 0) target.searchParams.set("tags", tags.map((tag) => encodeURIComponent(tag)).join(","));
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
        <p class="text-xs font-semibold uppercase text-muted-foreground">
          From your logbook
        </p>
        {#if atproto.configured}
          <div class="flex flex-wrap gap-1.5">
            {#each PREMADE_FILTERS as premade (premade.kind)}
              <Button
                size="xs"
                variant={premades.includes(premade.kind) ? "default" : "outline"}
                disabled={premade.kind === "ticked"}
                title={premade.kind === "ticked" ? "Every entry of the logbook is a log" : undefined}
                onclick={() => togglePremade(premade.kind)}
              >
                <!-- @wc-ignore -->
                <span class="{premade.icon} shrink-0 size-3.5"></span>
                {premade.label}
              </Button>
            {/each}
          </div>
        {:else}
          <p class="text-xs text-muted-foreground">
            <button
              type="button"
              class="text-primary underline underline-offset-2"
              onclick={() => loginPrompt.open("atproto")}
            >
              Log in
            </button>
            to search among your logs, bookmarks, ratings and comments.
          </p>
        {/if}
      </section>

      <section class="flex flex-col gap-2">
        <p class="text-xs font-semibold uppercase text-muted-foreground">Filters</p>
        <div class="flex flex-wrap gap-x-3 gap-y-1">
          {#each TYPES as [type, label] (type)}
            <label class="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={types.includes(type)}
                onchange={() => toggleType(type)}
              />
              {label}
            </label>
          {/each}
          <Button
            size="xs"
            variant={hasImage ? "default" : "outline"}
            class="ml-1"
            onclick={toggleHasImage}
          >
            <span class="icon-[lucide--image] shrink-0 size-3.5"></span>
            Has image
          </Button>
        </div>

        <div class="flex flex-wrap items-center gap-2">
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

          <GradeSelect bind:value={draftGradeText.min} scale={gradeScale} placeholder="Min grade" />
          <GradeSelect bind:value={draftGradeText.max} scale={gradeScale} placeholder="Max grade" />
        </div>

        <!-- Length filter with a comparison operator (issue #684): the value is typed in the
             user's units and converted to meters at match time -->
        <label class="flex w-fit items-center gap-1.5 text-muted-foreground">
          Length
          <Select aria-label="Length comparison" class="h-7 w-auto py-0" bind:value={draftLengthOp}>
            <option value=">=">≥</option>
            <option value="<=">≤</option>
            <option value="=">=</option>
          </Select>
          <Input
            class="h-7 w-20"
            inputmode="decimal"
            aria-label="Length in {settings.imperial ? 'feet' : 'meters'}"
            bind:value={draftLengthText}
          />
          {settings.imperial ? "ft" : "m"}
        </label>

        <!-- The logbook-specific criteria (issue #777): the logs carry their own climbed date -->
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

        <div class="flex flex-wrap items-center gap-2">
          <WithinPlaceInput
            bind:segments={withinSegments}
            bind:text={withinText}
            class="min-w-56 flex-1"
          />
        </div>

        <!-- Tag filter rows (issue #269): no add button, the bottom row is always ready for a new query -->
        <div class="flex flex-col gap-1.5" role="group" aria-label="Tag filters">
          {#each tagRows as row, i (i)}
            <div class="flex items-center gap-1.5">
              <Input
                placeholder="Tag, e.g. climbing:length"
                class="h-8 flex-1"
                aria-label="Tag name"
                bind:value={tagRows[i]!.key}
                onblur={() => onTagBlur(i)}
              />
              <Select aria-label="Comparison" class="h-8 w-auto py-0" bind:value={tagRows[i]!.op}>
                {#each TAG_OPS as op (op.value)}
                  <option value={op.value}>{op.label}</option>
                {/each}
              </Select>
              <Input
                placeholder="Value"
                class="h-8 w-28"
                aria-label="Tag value"
                bind:value={tagRows[i]!.value}
                onblur={() => onTagBlur(i)}
              />
              <Button
                size="icon-sm"
                variant="ghost"
                title="Remove this filter"
                aria-label="Remove this filter"
                onclick={() => removeTagRow(i)}
              >
                <span class="icon-[lucide--x] shrink-0 size-3.5"></span>
              </Button>
            </div>
          {/each}
        </div>
      </section>

      <section class="flex flex-col gap-2" aria-label="Search results overview">
        <p class="text-xs font-semibold uppercase text-muted-foreground">
          Results
        </p>
        <p class="text-xs text-muted-foreground">
          Choose Apply filters to filter your logs.
        </p>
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




