<script lang="ts">
  import { INDENT_STEP_PX, ROW_HEIGHT, SPINE } from "./tree.js";

  /** Depth of the shallowest visible row, as if the list was scrolled that far */
  let depth = $state(3);

  const visible = $derived(SPINE.slice(depth));
  const offset = $derived(depth * INDENT_STEP_PX);
  const path = $derived(["World", ...SPINE.slice(0, depth).map((row) => row.name)]);
</script>

<div class="not-prose rounded-lg border bg-sidebar">
  <div class="flex flex-wrap items-center gap-x-1 border-b px-3 py-1.5 text-xs leading-4 text-muted-foreground">
    {#each path as segment, index (index)}
      {#if index > 0}<span aria-hidden="true">›</span>{/if}
      <span>{segment}</span>
    {/each}
  </div>
  <div class="overflow-hidden py-1">
    <!-- Same layout as the real sidebar: a negative margin grows the container by the offset, so
         the rows gain that room (see tree-viewport.svelte) -->
    <div class="transition-[margin-left] duration-200 ease-out" style:margin-left="-{offset}px">
      {#each visible as row (row.name)}
        <div
          class="relative flex items-center gap-1 pr-7 pl-1.5"
          style:height="{ROW_HEIGHT}px"
          style:padding-left="{row.depth * INDENT_STEP_PX}px"
        >
          <!-- One guide line per ancestor level, exactly like the real sidebar rows -->
          {#each Array(row.depth) as _, level (level)}
            <span
              aria-hidden="true"
              class="absolute top-0 bottom-0 w-px bg-sidebar-border"
              style:left="{level * INDENT_STEP_PX + 10}px"
            ></span>
          {/each}
          <span class="size-4 shrink-0"></span>
          <span class="truncate {row.route ? 'text-muted-foreground' : ''}">{row.name}</span>
        </div>
      {/each}
    </div>
  </div>
  <div class="flex items-center gap-3 border-t px-3 py-2 text-xs">
    <input type="range" min="0" max={SPINE.length - 1} bind:value={depth} class="grow accent-primary" aria-label="Depth of the shallowest visible row" />
    <span class="shrink-0 font-mono text-muted-foreground">{depth} × {INDENT_STEP_PX}px = {offset}px</span>
  </div>
</div>
