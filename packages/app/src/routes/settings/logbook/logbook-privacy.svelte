<script lang="ts">
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import { Button } from "#components/ui/button/index.js";

  let error = $state<string>();

  async function setPrivacy(privateMode: boolean) {
    error = undefined;
    try {
      if (privateMode) await atproto.makeLogbookPrivate();
      else await atproto.makeLogbookPublic();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
  }
</script>

<section class="grid gap-4 border-t py-6 sm:grid-cols-[minmax(0,1fr)_minmax(16rem,20rem)] sm:items-start">
  <div>
    <h2 class="font-medium">Privacy</h2>
    <p class="mt-1 text-sm text-muted-foreground">
      My ticks and star ratings are public by default: anyone can read them in my Atmosphere
      repository, and other climbing apps can build on them. I can move them to a private space of
      my own instead, where only I and the apps I authorize can read them.
    </p>
    {#if error && atproto.needsNewPermissions}
      <p class="mt-2 text-sm text-destructive">
        Reconnect your Atmosphere account in the account settings to grant the new permissions.
      </p>
    {:else if error}
      <p class="mt-2 text-sm text-destructive">{error}</p>
    {/if}
  </div>
  <div class="flex flex-col items-start gap-2">
    {#if atproto.logbookPrivacyBusy}
      <p class="text-sm text-muted-foreground">Moving my logbook records...</p>
    {:else if atproto.logbookPrivate}
      <p class="text-sm text-muted-foreground">My ticks and ratings are private.</p>
      <Button variant="outline" size="sm" onclick={() => setPrivacy(false)}>Make them public</Button>
    {:else}
      <Button variant="outline" size="sm" onclick={() => setPrivacy(true)}>Make them private</Button>
    {/if}
  </div>
</section>
