<script lang="ts">
  import * as Popover from "#components/ui/popover/index.js";
  import { Button } from "#components/ui/button/index.js";
  import Input from "#components/ui/input/input.svelte";
  import HolyGrade from "./holy-grade.svelte";
  import type { Scale } from "@bloknote/holy-grade";

  /**
   * Compact grade picker (issue #684): a popover listing the grades of one scale, like the full
   * grade picker of the editable grade value. Clicking the selected grade again clears it.
   * With `scales`, typing filters the grades of every given scale, each result labeled with it,
   * and `onpick` reports the picked entry's scale.
   */
  let {
    value = $bindable(""),
    scale,
    scales,
    placeholder,
    onpick,
    convert = true,
  }: {
    value?: string;
    scale: Scale;
    /** When set, typing filters the grades of every given scale, each result labeled with it */
    scales?: Scale[];
    placeholder: string;
    /** When set, picking reports the entry's scale instead of toggling the value */
    onpick?: (scale: Scale, name: string) => void;
    /** Whether the grades are translated to the preferred scale (issue #749): grade translator
     * pickers must show every scale in its own notation, so they pass false */
    convert?: boolean;
  } = $props();

  let open = $state(false);
  let filter = $state("");

  const filtering = $derived(filter.trim() !== "");
  const searchableScales = $derived(scales ?? [scale]);
  const filtered = $derived.by(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return [...scale.gradeMapping.keys()].map((name) => ({ scale, name }));
    const results: { scale: Scale; name: string }[] = [];
    for (const searchable of searchableScales) {
      for (const name of searchable.gradeMapping.keys()) {
        // Matching anywhere in the name, not just the prefix (issue #789): "13" finds "5.13a"
        if (name.toLowerCase().includes(query)) results.push({ scale: searchable, name });
        if (results.length >= 40) return results;
      }
    }
    return results;
  });

  function pick(entry: { scale: Scale; name: string }) {
    filter = "";
    open = false;
    if (onpick) {
      onpick(entry.scale, entry.name);
      return;
    }
    value = value === entry.name ? "" : entry.name;
  }
</script>

<Popover.Root bind:open>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button {...props} variant={value ? "secondary" : "outline"} size="sm" class="justify-between">
        {#if value}
          <HolyGrade grade={{ v: value, scale: scale.id }} {convert} />
        {:else}
          <span class="text-muted-foreground">{placeholder}</span>
        {/if}
        <span class="icon-[lucide--chevron-down] shrink-0 size-4"></span>
      </Button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content class="w-auto p-2" align="start">
    <Input bind:value={filter} placeholder="Filter grades" class="mb-1 h-7 w-full text-xs" aria-label="Filter grades" />
    <div class="flex max-h-60 min-w-28 flex-col gap-0.5 overflow-y-auto pr-1" role="listbox" aria-label="{placeholder}s">
      {#each filtered as entry (entry.scale.id + entry.name)}
        {@const selected = !filtering && value === entry.name}
        <Button
          variant={selected ? "secondary" : "ghost"}
          size="sm"
          class="w-full justify-between gap-2 px-2 font-normal"
          role="option"
          aria-selected={selected}
          onclick={() => pick(entry)}
        >
          <HolyGrade grade={{ v: entry.name, scale: entry.scale.id }} {convert} />
          {#if filtering && scales}
            <span class="text-[11px] text-muted-foreground">{entry.scale.id}</span>
          {:else if selected}
            <span class="icon-[lucide--check] shrink-0 size-3.5 text-muted-foreground"></span>
          {/if}
        </Button>
      {:else}
        <p class="px-2 py-1 text-xs text-muted-foreground">No grades</p>
      {/each}
    </div>
  </Popover.Content>
</Popover.Root>
