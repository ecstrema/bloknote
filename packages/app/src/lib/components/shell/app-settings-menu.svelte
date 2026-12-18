<script lang="ts">
  import { resolve } from "$app/paths";
  import { Button } from "#components/ui/button/index.js";

  // The profile icon always opens the Settings page (issue #623); the Logbook and Lists have
  // their own entries in the sections sidebar.
  const href = $derived(resolve("/settings"));
</script>

<Button {href} variant="outline" size="icon-lg" aria-label="Profile & settings">
  <span class="icon-[lucide--user-round] shrink-0 size-4"></span>
</Button>
