<script lang="ts">
  import { INDENT_STEP_PX, ROW_HEIGHT } from "./tree.js";

  const rows = [
    { name: "Europe", depth: 0 },
    { name: "France", depth: 1 },
    { name: "Cévennes", depth: 2 },
    { name: "Corniche des Cévennes", depth: 3 },
  ];
</script>

<div class="not-prose rounded-lg border bg-sidebar">
  {#each rows as row (row.name)}
    <div
      class="relative flex items-center gap-1 px-1.5"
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
      <span class="truncate">{row.name}</span>
      <span class="ms-auto font-mono text-xs text-muted-foreground">{row.depth * INDENT_STEP_PX}px</span>
    </div>
  {/each}
  <p class="border-t px-3 py-1.5 text-xs text-muted-foreground">
    Every level of the hierarchy adds another {INDENT_STEP_PX}px, no matter how deep the row already is.
  </p>
</div>
