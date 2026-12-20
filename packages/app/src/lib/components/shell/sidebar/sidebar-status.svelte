<script lang="ts">
  import * as Sidebar from "#components/ui/sidebar/index.js";
  import { Button } from "#components/ui/button/index.js";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import { online } from "svelte/reactivity/window";

  /** Whether the whole dataset is stored locally; while downloading there is nothing to warn about */
  const incompleteData = $derived(localDb.status !== "unknown" && localDb.status !== "ready");
  /** Offline the app is indicated in the header, and a dataset download could not run anyway.
   * The button also stands on the error state: a failed build (a mid-download network error) is
   * retried from there, `download()` re-opens the database (issue #705) */
  const canDownload = $derived(online.current !== false);
</script>

{#if incompleteData}
  <Sidebar.Footer class="border-t bg-sidebar px-2 py-1.5 text-xs text-muted-foreground">
    <span class="flex items-center gap-1.5">
      <span class="icon-[lucide--database] size-3.5 shrink-0" aria-hidden="true"></span>
      {#if localDb.status === "error"}
        Local storage is unavailable: search only covers the pages you opened.
      {:else}
        Only the pages you visited are stored: search may be incomplete.
      {/if}
    </span>
    {#if canDownload}
      {#if localDb.status === "downloading"}
        <span class="flex items-center gap-1.5">
          <span class="icon-[lucide--loader-circle] size-3.5 shrink-0 animate-spin" aria-hidden="true"></span>
          Downloading all data...
        </span>
      {:else}
        <Button size="xs" variant="outline" class="self-start" onclick={() => localDb.download()}>
          Download all data
        </Button>
      {/if}
    {/if}
  </Sidebar.Footer>
{/if}