<script lang="ts">
  /**
   * The logbook search in the top sticky bar (issue #752): a quick text search over the logs
   * (route name, manual name, comment), plus the advanced search button opening the filter
   * dialog — the same dialog as the world search, targeting the logbook filters (issue #757).
   * The URL stays the single source of truth: the input writes the `q` param with a replacing
   * shallow goto (a keystroke must not flood the history, like the world search), while dialog
   * applies are pushed (issue #761).
   */
  import { goto } from "$app/navigation";
  import { Button } from "#components/ui/button/index.js";
  import { Input } from "#components/ui/input/index.js";
  import LogbookFilters from "./logbook-filters.svelte";
  import {
    logbookFilterLabel,
    readLogbookFiltersFromParams,
    writeLogbookFilterWithoutText,
    type LogbookFilter,
  } from "./logbook-filter.js";

  let { filter }: { filter?: LogbookFilter } = $props();

  let open = $state(false);

  /** The text criterion of the active filter, whatever kind carries it */
  function textOf(filter: LogbookFilter | undefined): string {
    if (!filter) return "";
    if (filter.kind === "text") return filter.value;
    if (filter.kind !== "search") return "";
    return readLogbookFiltersFromParams(new URLSearchParams(filter.value)).find((part) => part.kind === "text")
      ?.value ?? "";
  }

  const urlQuery = $derived(textOf(filter));
  let query = $state("");
  // External changes to the text param (browser back, a dialog apply) are adopted; typing does
  // not trigger this: the URL only changes once the debounced write lands with the same value
  $effect(() => {
    query = urlQuery;
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  function onInput() {
    clearTimeout(timer);
    timer = setTimeout(commitQuery, 300);
  }

  function commitQuery() {
    const target = new URL(window.location.href);
    // The other criteria of the active filter survive: only the text part is rewritten
    writeLogbookFilterWithoutText(filter, target);
    if (query.trim()) target.searchParams.set("q", query.trim());
    void goto(target, { replace: true, shallow: true });
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      clearTimeout(timer);
      commitQuery();
    }
  }

  function clearFilter() {
    clearTimeout(timer);
    const target = new URL(window.location.href);
    writeLogbookFilterWithoutText(undefined, target);
    void goto(target, { shallow: true });
  }
</script>

<div class="flex min-w-0 shrink-0 items-center gap-1.5">
  <Input
    class="h-8 w-44 sm:w-56"
    placeholder="Search your logs..."
    aria-label="Search your logs"
    bind:value={query}
    oninput={onInput}
    onkeydown={onKeydown}
  />
  {#if filter}
    <!-- The active filter pill (issue #747): clicking opens the shared filter dialog (issue #757),
         the x clears it without opening -->
    <div
      class="flex h-8 shrink-0 items-center gap-1 rounded-full bg-secondary pr-1 pl-2.5 text-sm text-secondary-foreground"
    >
      <button
        type="button"
        class="flex min-w-0 items-center gap-1.5"
        title="Open the filter dialog"
        onclick={() => (open = true)}
      >
        <span class="icon-[lucide--filter] shrink-0 size-4 text-amber-500"></span>
        <span class="max-w-48 truncate">{logbookFilterLabel(filter)}</span>
      </button>
      <button
        type="button"
        class="shrink-0 rounded-full p-1 transition-colors hover:bg-secondary/80"
        title="Clear the active filter"
        aria-label="Clear the active filter"
        onclick={clearFilter}
      >
        <span class="icon-[lucide--x] shrink-0 size-3.5"></span>
      </button>
    </div>
  {:else}
    <Button
      size="icon-sm"
      variant="ghost"
      title="Advanced search"
      aria-label="Advanced search"
      onclick={() => (open = true)}
    >
      <span class="icon-[lucide--sliders-horizontal] size-4"></span>
    </Button>
  {/if}
  <LogbookFilters bind:open {filter} />
</div>
