<script lang="ts">
  import { resolve } from "$app/paths";
  import { Button } from "#components/ui/button/index.js";
  import { atproto } from "#lib/data/network/atproto.svelte.js";

  // The Logbook is the first tab (issue #613): it opens when the user is connected to Atmosphere,
  // otherwise the Settings page does.
  const href = $derived(atproto.configured ? resolve("/settings/logbook") : resolve("/settings"));
</script>

<Button {href} variant="outline" size="icon-lg" aria-label="Profile & settings">
  <span class="icon-[lucide--user-round] shrink-0 size-4"></span>
</Button>
