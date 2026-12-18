<script lang="ts">
  import * as Popover from "#components/ui/popover/index.js";
  import { Button } from "#components/ui/button/index.js";
  import Input from "#components/ui/input/input.svelte";
  import HolyGrade from "./holy-grade.svelte";
  import type { Scale } from "@bloknote/holy-grade";

  /**
   * Compact grade picker (issue #684): a popover listing the grades of one scale, like the full
   * grade picker of the editable grade value. Clicking the selected grade again clears it.
   */
  let {
    value = $bindable(""),
    scale,
    placeholder,
  }: {
    value?: string;
    scale: Scale;
    placeholder: string;
  } = $props();

  let open = $state(false);
  let filter = $state("");

  const grades = $derived([...scale.gradeMapping.keys()]);
  const filtered = $derived.by(() => {
    const query = filter.trim().toLowerCase();
    return query ? grades.filter((name) => name.toLowerCase().startsWith(query)) : grades;
  });

  function pick(name: string) {
    value = value === name ? "" : name;
    open = false;
  }
</script>

<Popover.Root bind:open>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button {...props} variant={value ? "secondary" : "outline"} size="sm" class="justify-between">
        {#if value}
          <HolyGrade grade={{ v: value, scale: scale.id }} convert={true} />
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
      {#each filtered as name (name)}
        {@const selected = value === name}
        <Button
          variant={selected ? "secondary" : "ghost"}
          size="sm"
          class="w-full justify-between px-2 font-normal"
          role="option"
          aria-selected={selected}
          onclick={() => pick(name)}
        >
          <HolyGrade grade={{ v: name, scale: scale.id }} convert={true} />
          {#if selected}
            <span class="icon-[lucide--check] shrink-0 size-3.5 text-muted-foreground"></span>
          {/if}
        </Button>
      {:else}
        <p class="px-2 py-1 text-xs text-muted-foreground">No grades</p>
      {/each}
    </div>
  </Popover.Content>
</Popover.Root>
