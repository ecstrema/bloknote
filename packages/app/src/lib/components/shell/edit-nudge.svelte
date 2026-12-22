<script lang="ts">
  import { onMount } from "svelte";
  import { isLoggedIn } from "osm-api";
  import { online } from "svelte/reactivity/window";
  import { sharedOsmUser } from "#lib/data/app-state.js";
  import { loginPrompt } from "#lib/data/login-prompt.svelte.js";
  import { Button } from "#components/ui/button/index.js";

  const DISMISS_KEY = "bloknote:edit-nudge-dismissed";
  /** Seconds of browsing before the nudge appears: it must not get in the way */
  const DELAY_MS = 12_000;

  let visible = $state(false);

  onMount(() => {
    if (isLoggedIn() || localStorage.getItem(DISMISS_KEY)) return;
    const timeout = setTimeout(() => (visible = !isLoggedIn()), DELAY_MS);
    return () => clearTimeout(timeout);
  });

  // Logging in from the shared dialog closes it, and it never renders while logged in (issue #265).
  // Editing needs the OSM API, so it also stays hidden offline (issue #469).
  $effect(() => {
    if (sharedOsmUser.loggedIn) visible = false;
  });
  const show = $derived(visible && online.current && !sharedOsmUser.loggedIn);

  function dismiss() {
    visible = false;
    localStorage.setItem(DISMISS_KEY, "true");
  }
</script>

{#if show}
  <div
    class="fixed bottom-5 left-5 z-10 flex max-w-72 flex-col gap-2 rounded-2xl bg-popover p-4 text-popover-foreground shadow"
    role="status"
  >
    <div class="flex items-start justify-between gap-2">
      <p class="text-sm font-medium">Everything here is editable</p>
      <button type="button" class="text-muted-foreground hover:text-foreground" aria-label="Dismiss" onclick={dismiss}>
        <span class="icon-[lucide--x] size-4"></span>
      </button>
    </div>
    <p class="text-xs text-muted-foreground">
      Fix a name, add a grade, or map a missing route: your edits are shared with other apps, and every climber benefits.
    </p>
    <Button size="sm" class="self-start" onclick={() => loginPrompt.open("osm")}>
      <span class="icon-[lucide--pencil] shrink-0 size-4"></span>
      Log in with OpenStreetMap
    </Button>
  </div>
{/if}
