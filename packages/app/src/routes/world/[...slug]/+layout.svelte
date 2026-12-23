<script lang="ts">
  // The shell (sidebar, header) and the pending-edits "Save" button moved into the root layout
  // (issues #497, #787): the map pages only add the edit overlays, which are world-specific
  import type { Snippet } from "svelte";
  import EditButton from "#components/shell/edit-button.svelte";

  const { children }: { children: Snippet } = $props();
</script>

{@render children?.()}
<EditButton />

