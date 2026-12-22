<script lang="ts">
  import { INDENT_STEP_PX, ROW_HEIGHT, SIDEBAR_WIDTH_PX } from "./tree.js";

  const rows = [
    { name: "Americas", depth: 0 },
    { name: "North America", depth: 1 },
    { name: "Canada", depth: 2 },
    { name: "Quebec", depth: 3 },
    { name: "Laurentides", depth: 4 },
    { name: "Mont-Larose / Weir", depth: 5 },
    { name: "Mur du Capitaine", depth: 6 },
    { name: "Oh Capitaine Mon Capitaine", depth: 7 },
  ];
</script>

<!-- Scrolls sideways on small screens instead of widening the page (issue #735) -->
<div class="not-prose overflow-x-auto rounded-lg border bg-sidebar">
  {#each rows as row (row.name)}
    <div
      class="relative flex w-max min-w-full items-center gap-1 px-1.5"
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
      <!-- Where the default sidebar ends: the names truncate here, so the deep rows only get
           what is left between the indentation and this line -->
      <span
        aria-hidden="true"
        class="absolute top-0 bottom-0 w-0 border-l border-dashed border-foreground/25"
        style:left="{SIDEBAR_WIDTH_PX}px"
      ></span>
      <span class="size-4 shrink-0"></span>
      <span class="truncate">{row.name}</span>
      <span class="ms-auto font-mono text-xs text-muted-foreground">
        {row.depth * INDENT_STEP_PX}px
      </span>
    </div>
  {/each}
</div>
