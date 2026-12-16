<script lang="ts">
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import AtprotoLogin from "#lib/components/atproto-login.svelte";
  import LogbookPrivacy from "./logbook-privacy.svelte";
  import UserStatsPanel from "./user-stats-panel.svelte";
  import TickImport from "./tick-import.svelte";
  import TicksList from "./ticks-list.svelte";
  import RemoteLogbook from "./remote-logbook.svelte";
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import {
    readLogbookFilterFromParams,
    serializeLogbookFilter,
    toggleLogbookFilter,
    writeLogbookFilterToParams,
    type LogbookFilter,
    type LogbookSortMode,
  } from "./logbook-filter.js";
  import { browser } from "$app/env";

  // Another climber's logbook (issue #516): a ?did= param (DID or handle) shows their public
  // logs read-only instead of the local logbook. The param is client-only: the page is
  // prerendered, where searchParams is unavailable.
  const remoteDid = $derived(browser ? (page.url.searchParams.get("did") || undefined) : undefined);

  let filter = $state<LogbookFilter | undefined>(
    browser ? readLogbookFilterFromParams(page.url.searchParams) : undefined,
  );
  let sort = $state<LogbookSortMode>("places");

  $effect(() => {
    const next = readLogbookFilterFromParams(page.url.searchParams);
    if (serializeLogbookFilter(next) !== serializeLogbookFilter(filter)) filter = next;
  });

  function setFilter(next: LogbookFilter) {
    filter = toggleLogbookFilter(filter, next);
    const url = new URL(window.location.href);
    writeLogbookFilterToParams(filter, url);
    void goto(url, { replace: true, shallow: true });
  }
</script>

{#if remoteDid}
  <RemoteLogbook did={remoteDid} />
{:else}
  {#if !atproto.configured}
    <!-- Not connected (issue #263): the same Atmosphere login form as the account page. The
         locally cached logs still show below: the session restore can hang or fail after an app
         update (issue #548), and the logs must not disappear behind the login form. -->
    <section class="grid gap-4 border-t py-6 sm:grid-cols-[minmax(0,1fr)_minmax(16rem,20rem)] sm:items-start">
      <div>
        <h2 class="font-medium">Atmosphere</h2>
        <p class="mt-1 text-sm text-muted-foreground">
          Stores your personal climbing activity on Atmosphere—logbook entries and ascents, comments, star ratings,
          and bookmarked climbs—in your own data repository, separate from OpenStreetMap.
        </p>
      </div>
      <AtprotoLogin />
    </section>
  {:else}
    <TickImport />
  {/if}
  {#if atproto.configured}
    <LogbookPrivacy />
  {/if}
  {#if atproto.configured || atproto.ticks.length > 0 || atproto.stars.length > 0 || atproto.comments.length > 0 || atproto.ratings.length > 0}
    <UserStatsPanel {filter} onfilter={setFilter} onlength={() => (sort = "length")} />
    <TicksList {filter} bind:sort onclear={() => filter && setFilter(filter)} />
  {/if}
{/if}
