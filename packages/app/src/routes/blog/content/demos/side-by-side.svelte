<script lang="ts">
  import TreeViewport from "./tree-viewport.svelte";
  import { DEMO_TREE } from "./tree.js";

  // Both viewports share one scroll position: scrolling either one scrolls the other, so the
  // comparison always looks at the exact same rows
  let scrollTop = $state(0);
</script>

<!-- Both viewports are as wide as the real sidebar, so the difference is the one users feel -->
<div class="not-prose grid max-w-md gap-4 sm:grid-cols-2">
  <div class="flex min-w-0 flex-col gap-1">
    <p class="text-xs font-medium text-muted-foreground">Fixed offset</p>
    <TreeViewport tree={DEMO_TREE} auto={false} height={300} bind:scrollTop />
  </div>
  <div class="flex min-w-0 flex-col gap-1">
    <p class="text-xs font-medium text-muted-foreground">Auto offset</p>
    <TreeViewport tree={DEMO_TREE} auto={true} height={300} bind:scrollTop />
  </div>
</div>
