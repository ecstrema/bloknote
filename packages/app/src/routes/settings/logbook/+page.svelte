<script lang="ts">
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import AtprotoLogin from "#lib/components/atproto-login.svelte";
  import LogbookPrivacy from "./logbook-privacy.svelte";
  import UserStatsPanel from "./user-stats-panel.svelte";
  import TickImport from "./tick-import.svelte";
  import TicksList from "./ticks-list.svelte";
  import RemoteLogbook from "./remote-logbook.svelte";
  import LogbookUserSearch from "./logbook-user-search.svelte";
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import {
    readLogbookFilterFromParams,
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

  // The filter lives in the URL params (issue #407). A shallow `goto` does not update `page.url`
  // (only `page.shallow.url`), so the params are read from the shallow target when there is one —
  // reading the stale `page.url` instead would snap the filter back on every click and force a
  // reload for it to apply (issue #624). The URL stays the single source of truth: `setFilter`
  // only writes the params, and the derived filter follows.
  const filterUrl = $derived(page.shallow?.url ?? page.url);
  const filter = $derived(
    browser ? readLogbookFilterFromParams(filterUrl.searchParams) : undefined,
  );
  let sort = $state<LogbookSortMode>("places");

  function setFilter(next: LogbookFilter | undefined) {
    const target = new URL(window.location.href);
    writeLogbookFilterToParams(next, target);
    void goto(target, { replace: true, shallow: true });
  }

  /** Clicking a chart or stat toggles its filter (issue #406) */
  function toggleFilter(next: LogbookFilter) {
    setFilter(toggleLogbookFilter(filter, next));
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
    <LogbookUserSearch />
    <UserStatsPanel {filter} onfilter={toggleFilter} onlength={() => (sort = "length")} />
    <TicksList {filter} bind:sort onclear={() => setFilter(undefined)} onfilter={setFilter} />
  {/if}
{/if}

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
