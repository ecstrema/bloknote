<script lang="ts">
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import * as Dialog from "#components/ui/dialog/index.js";
  import * as DropdownMenu from "#components/ui/dropdown-menu/index.js";
  import { Button } from "#components/ui/button/index.js";
  import { Select } from "#components/ui/select/index.js";
  import Input from "#components/ui/input/input.svelte";
  import { gradeTextToReference } from "#lib/data/db/grade-text.js";
  import { parseTagFilter } from "#lib/data/db/tag-filter.js";
  import type { SearchFilters, TagFilter } from "#lib/data/db/types.js";
  import {
    searchState,
    type PremadeFilterKind,
  } from "./search-state.svelte.js";
  import WithinPlaceInput from "./within-place-input.svelte";
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import { loginPrompt } from "#lib/data/login-prompt.svelte.js";
  import { settings } from "#lib/data/settings.svelte.js";
  import { getDefaultGradingScales } from "#lib/data/parse/region-grading.js";
  import GradeSelect from "#components/grade/grade-select.svelte";
  import { untrack } from "svelte";
  import { page } from "$app/state";
  import { CLIMBING_STYLE_OPTIONS } from "@bloknote/osm-climbing";
  import { getScale } from "@bloknote/holy-grade";
  import type { LengthOp } from "./search-state.svelte.js";

  let {
    open = $bindable(false),
    onShowResults,
  }: { open?: boolean; onShowResults: () => void } = $props();

  const TYPES = [
    ["route", "Routes"],
    ["area", "Areas"],
    ["gym", "Gyms"],
  ] as const;

  const STYLES = [
    ...CLIMBING_STYLE_OPTIONS,
    ["speed", "Speed"] as const,
    ["multipitch", "Multi-pitch"] as const,
  ];
  const onExplorePage = $derived(page.url.pathname === resolve("/explore"));
  /** Slug of the world page the dialog was opened from, for the "within this place" shortcut (issue #385) */
  const currentPlaceSlug = $derived(page.params.slug ?? "");
  /** The route scale of the browsed place, used by the grade pickers (issue #684) */
  const gradeScale = $derived(getScale(getDefaultGradingScales(currentPlaceSlug).route)!);

  /** The premade "from your logbook" filters the user can toggle (issue #166) */
  const PREMADE_FILTERS = [
    // @wc-context: Filter: climbs you logged
    { kind: "ticked", label: "Logged", icon: "icon-[lucide--check-circle-2]" },
    {
      kind: "bookmarked",
      label: "Bookmarked",
      icon: "icon-[lucide--bookmark]",
    },
    // @wc-context: Filter: climbs you rated
    { kind: "rated", label: "Rated", icon: "icon-[lucide--gauge]" },
    {
      kind: "commented",
      label: "Commented",
      icon: "icon-[lucide--message-circle]",
    },
  ] as const satisfies readonly {
    kind: PremadeFilterKind;
    label: string;
    icon: string;
  }[];

  let textInput = $state<HTMLInputElement | null>(null);
  const emptyFilters = (): SearchFilters => ({
    text: "",
    types: [],
    styles: [],
    tags: [],
    within: undefined,
  });
  let draftFilters = $state<SearchFilters>(emptyFilters());
  let draftGradeText = $state({ min: "", max: "" });
  let draftPremades = $state<PremadeFilterKind[]>([]);
  let draftLengthText = $state("");
  let draftLengthOp = $state<LengthOp>(">=");
  /** "Has image" is a toggle on top of the tag filters: it owns the wikimedia_commons tag (issue #391) */
  const HAS_IMAGE_TAG = "wikimedia_commons";
  let draftHasImage = $state(false);
  /** The "within place" breadcrumb chips and the text being typed (see WithinPlaceInput) */
  let withinSegments = $state<string[]>([]);
  let withinText = $state("");

  /**
   * Tag filter rows (issue #269): one row per filter with separate tag, comparison and value
   * fields, no "add" button. The last row stays empty and ready for a new query: typing in it
   * grows the list, blurring an untouched row removes it again.
   */
  interface TagRow {
    key: string;
    op: NonNullable<TagFilter["op"]>;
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

  $effect(() => {
    // Seed the rows from the active filters whenever the dialog opens. Everything is read inside
    // untrack so the effect only depends on `open`: re-seeding on every search state change
    // would wipe the draft while the user is editing it (issue #391).
    if (!open) return;
    untrack(() => {
      const filters = $state.snapshot(searchState.filters);
      draftHasImage = filters.tags.some((tag) => tag.key === HAS_IMAGE_TAG);
      tagRows = [
        ...filters.tags
          .filter((tag) => tag.key !== HAS_IMAGE_TAG)
          .map((tag) => ({
            key: tag.key,
            op: tag.op ?? "=",
            value: tag.value,
          })),
        emptyRow(),
      ];
      // The has-image tag stays part of draftFilters.tags so the draft stays "active" and the
      // committed filters keep it; syncTagRows recomposes it from the toggle below. The within
      // place is edited as breadcrumbs in the dedicated input, not in draftFilters.
      draftFilters = { ...filters, within: undefined };
      withinSegments = (filters.within ?? "").split("/").filter(Boolean);
      withinText = "";
      draftGradeText = { ...searchState.gradeText };
      draftPremades = [...searchState.premades];
      draftLengthText = searchState.lengthText;
      draftLengthOp = searchState.lengthOp;
    });
  });

  /** Converts a row to a filter: an expression pasted into the tag field keeps working (issue #236) */
  function rowToFilter(row: TagRow): TagFilter | undefined {
    const key = row.key.trim();
    if (!key) return undefined;
    const parsed = parseTagFilter(key);
    if (parsed && (parsed.op || parsed.value)) {
      return {
        key: parsed.key,
        op: row.op === "=" && !row.value.trim() ? (parsed.op ?? "=") : row.op,
        value: parsed.value || row.value.trim(),
      };
    }
    return { key, op: row.op, value: row.value.trim() };
  }

  /**
   * Pushes the filled rows plus the has-image toggle into the search state, keeping one empty row
   * at the bottom. The wikimedia_commons tag is owned by the toggle, not by the rows: recomposing
   * the tags from the rows alone used to silently drop it on every commit (issue #391).
   */
  function syncTagRows() {
    const rowTags = tagRows
      .flatMap(rowToFilter)
      .filter((tag): tag is TagFilter => !!tag && tag.key !== HAS_IMAGE_TAG);
    draftFilters.tags = draftHasImage
      ? [...rowTags, { key: HAS_IMAGE_TAG, value: "" }]
      : rowTags;
    const last = tagRows.at(-1);
    if (!last || last.key.trim() !== "" || last.value.trim() !== "")
      tagRows = [...tagRows, emptyRow()];
  }

  function onTagInput() {
    // Kept local: the global search is only started when the user submits the dialog.
  }

  function onTagBlur(index: number) {
    // An empty row that is not the bottom "new query" row disappears when the user defocuses it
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

  /** Flushes pending tag row edits, e.g. before showing the results or closing the dialog */
  function flushTagRows() {
    syncTagRows();
  }

  $effect(() => {
    if (open) requestAnimationFrame(() => textInput?.focus());
  });

  const minInvalid = $derived(
    draftGradeText.min.trim() !== "" &&
      gradeTextToReference(draftGradeText.min) === undefined,
  );
  const maxInvalid = $derived(
    draftGradeText.max.trim() !== "" &&
      gradeTextToReference(draftGradeText.max) === undefined,
  );
  const styleSummary = $derived(
    draftFilters.styles.length === 0
      ? "Any style"
      : STYLES.filter(([s]) => draftFilters.styles.includes(s))
          .map(([, label]) => label)
          .join(", "),
  );
  const hasImage = $derived(draftHasImage);
  const draftActive = $derived(
    draftHasImage ||
      draftFilters.text.trim() !== "" ||
      draftFilters.types.length > 0 ||
      draftFilters.styles.length > 0 ||
      draftFilters.tags.length > 0 ||
      draftGradeText.min.trim() !== "" ||
      draftGradeText.max.trim() !== "" ||
      draftPremades.length > 0 ||
      draftLengthText.trim() !== "" ||
      withinSegments.length > 0 ||
      withinText.trim() !== "",
  );

  function toggle<T extends string>(list: T[], item: T): T[] {
    return list.includes(item)
      ? list.filter((i) => i !== item)
      : [...list, item];
  }

  function togglePremade(kind: PremadeFilterKind) {
    draftPremades = toggle(draftPremades, kind);
  }

  function toggleType(type: (typeof TYPES)[number][0]) {
    draftFilters.types = toggle(draftFilters.types, type);
  }

  function toggleHasImage() {
    draftHasImage = !draftHasImage;
  }

  /** The typed text (if any) becomes the last segment of the within place path */
  function commitWithin() {
    for (const segment of withinText.trim().split("/").filter(Boolean))
      withinSegments.push(segment);
    withinText = "";
    draftFilters.within =
      withinSegments.length > 0 ? withinSegments.join("/") : undefined;
  }

  function commitDraft() {
    flushTagRows();
    commitWithin();
    draftFilters.gradeMin = gradeTextToReference(draftGradeText.min);
    draftFilters.gradeMax = gradeTextToReference(draftGradeText.max);
    // Only the fields the dialog manages are committed: the active query may carry filters set
    // elsewhere (chart clicks set discipline/ungraded/gyms, issue #391) which the draft does not
    // track — replacing the whole object used to reset the search to its previous value.
    searchState.filters = {
      ...$state.snapshot(searchState.filters),
      ...$state.snapshot(draftFilters),
    };
    searchState.gradeText = { ...draftGradeText };
    searchState.premades = [...draftPremades];
    searchState.lengthText = draftLengthText;
    searchState.lengthOp = draftLengthOp;
  }

  function showResults() {
    if (minInvalid || maxInvalid) return;
    commitDraft();
    onShowResults();
  }

  /** Opens the overview plots of the current results in a full page (issue #214) */
  function exploreResults() {
    if (minInvalid || maxInvalid) return;
    commitWithin();
    // The draft query is written straight into the /explore URL params instead of being committed
    // first: committing would wake the sidebar's shallow URL-sync goto, which cancels a pending
    // navigation — the dialog just closed and nothing happened (issue #391). The explore page
    // adopts the query from the URL when it mounts.
    const url = new URL(resolve("/explore"), window.location.href);
    searchState.writeToUrl(url, {
      filters: $state.snapshot(draftFilters),
      premades: [...draftPremades],
      gradeText: { ...draftGradeText },
      lengthText: draftLengthText,
      lengthOp: draftLengthOp,
    });
    open = false;
    void goto(url);
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
    <Dialog.Header>
      <Dialog.Title>Search</Dialog.Title>
      <Dialog.Description>
        Find climbs everywhere and filter the sidebar tree.
      </Dialog.Description>
    </Dialog.Header>

    <div class="flex flex-col gap-5 text-sm">
      <Input
        bind:ref={textInput}
        placeholder="Name..."
        bind:value={draftFilters.text}
        aria-label="Search by name"
      />

      <section class="flex flex-col gap-2">
        <p class="text-xs font-semibold uppercase text-muted-foreground">
          From your logbook
        </p>
        {#if atproto.configured}
          <div class="flex flex-wrap gap-1.5">
            {#each PREMADE_FILTERS as premade (premade.kind)}
              <Button
                size="xs"
                variant={draftPremades.includes(premade.kind)
                  ? "default"
                  : "outline"}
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
              Connect Atmosphere
            </button>
            to search among your logs, bookmarks, ratings and comments.
          </p>
        {/if}
      </section>

      <section class="flex flex-col gap-2">
        <p class="text-xs font-semibold uppercase text-muted-foreground">
          Filters
        </p>
        <div class="flex flex-wrap gap-x-3 gap-y-1">
          {#each TYPES as [type, label] (type)}
            <label class="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={draftFilters.types.includes(type)}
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
                <Button
                  {...props}
                  variant="outline"
                  size="sm"
                  class="justify-between"
                >
                  {styleSummary}
                  <span class="icon-[lucide--chevron-down] shrink-0 size-4"
                  ></span>
                </Button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content class="w-48">
              <DropdownMenu.CheckboxGroup bind:value={draftFilters.styles}>
                {#each STYLES as [style, label] (style)}
                  <DropdownMenu.CheckboxItem
                    value={style}
                    closeOnSelect={false}
                  >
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
             user's units and converted to meters at search time -->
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

        <div class="flex flex-wrap items-center gap-2">
          <WithinPlaceInput
            bind:segments={withinSegments}
            bind:text={withinText}
            class="min-w-56 flex-1"
          />
          {#if currentPlaceSlug}
            <Button
              size="sm"
              variant="outline"
              onclick={() => {
                withinSegments = currentPlaceSlug.split("/");
                withinText = "";
              }}
              title="Only show results inside the place you are browsing"
            >
              <span class="icon-[lucide--map-pin] shrink-0 size-3.5"></span>
              This place
            </Button>
          {/if}
        </div>

        <!-- Tag filter rows (issue #269): no add button, the bottom row is always ready for a new query -->
        <div
          class="flex flex-col gap-1.5"
          role="group"
          aria-label="Tag filters"
        >
          {#each tagRows as row, i (i)}
            <div class="flex items-center gap-1.5">
              <Input
                placeholder="Tag, e.g. climbing:length"
                class="h-8 flex-1"
                aria-label="Tag name"
                bind:value={tagRows[i]!.key}
                oninput={onTagInput}
                onblur={() => onTagBlur(i)}
              />
              <Select
                aria-label="Comparison"
                class="h-8 w-auto py-0"
                bind:value={tagRows[i]!.op}
                onchange={onTagInput}
              >
                {#each TAG_OPS as op (op.value)}
                  <option value={op.value}>{op.label}</option>
                {/each}
              </Select>
              <Input
                placeholder="Value"
                class="h-8 w-28"
                aria-label="Tag value"
                bind:value={tagRows[i]!.value}
                oninput={onTagInput}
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
        {#if !draftActive}
          <p class="text-xs text-muted-foreground">
            Type a name or pick a filter to search.
          </p>
        {:else}
          <p class="text-xs text-muted-foreground">
            Your changes are ready. Choose Show results to run the search.
          </p>
        {/if}
      </section>
    </div>

    <Dialog.Footer>
      <Button
        variant="ghost"
        onclick={() => {
          // Clearing resets the whole active query, not only the draft: the panel closes since
          // there is nothing left to edit in it, and the draft re-seeds from the empty state
          searchState.clear();
          open = false;
        }}
      >
        <span class="icon-[lucide--x] size-4" aria-hidden="true"></span>
        Clear search
      </Button>
      {#if !onExplorePage}
        <Button variant="outline" onclick={exploreResults}>
          <span class="icon-[lucide--chart-column] size-4" aria-hidden="true"
          ></span>
          Explore
        </Button>
      {/if}
      <Button
        onclick={() => {
          showResults();
        }}
        disabled={minInvalid || maxInvalid}
      >
        <span class="icon-[lucide--search] size-4" aria-hidden="true"></span>
        Show results
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
