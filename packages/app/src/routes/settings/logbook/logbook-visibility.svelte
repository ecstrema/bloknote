<script lang="ts">
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import { Select } from "#components/ui/select/index.js";

  // The visibility picker is a dropdown with public and private (issue #744): it replaces the
  // "Make them public/private" buttons of the former Privacy section, now shown inside the
  // "Manage logs" section.
  let error = $state<string>();
  /** Optimistic picker value while a move runs; undefined tracks the actual logbook state */
  let picked = $state<string>();

  const visibility = $derived(picked ?? (atproto.logbookPrivate ? "private" : "public"));

  async function setPrivacy(value: string) {
    if (value === visibility) return;
    error = undefined;
    picked = value;
    try {
      if (value === "private") await atproto.makeLogbookPrivate();
      else await atproto.makeLogbookPublic();
      picked = undefined;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
      // Revert the picker to the actual state
      picked = undefined;
    }
  }
</script>

<div class="flex flex-col gap-1.5">
  <p class="text-sm text-muted-foreground">
    Your ticks and star ratings are public by default: anyone can read them in your Atmosphere
    repository, and other climbing apps can build on them. You can move them to a private space of
    your own instead, where only you and the apps you authorize can read them.
  </p>
  <div class="flex flex-wrap items-center gap-2">
    <Select
      aria-label="Visibility of your ticks"
      class="w-40"
      disabled={atproto.logbookPrivacyBusy}
      value={visibility}
      onchange={(e) => setPrivacy((e.target as HTMLSelectElement).value)}
    >
      <option value="public">Public</option>
      <option value="private">Private</option>
    </Select>
    {#if atproto.logbookPrivacyBusy}
      <p class="text-sm text-muted-foreground">Moving your logbook records...</p>
    {/if}
  </div>
  {#if error && atproto.needsNewPermissions}
    <p class="text-sm text-destructive">
      Reconnect your profile in the account settings to grant the new permissions.
    </p>
  {:else if error}
    <p class="text-sm text-destructive">{error}</p>
  {/if}
</div>
