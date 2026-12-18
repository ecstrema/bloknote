<script lang="ts">
  import { browser } from "$app/env";
  import { Button } from "#components/ui/button/index.js";
  import { Input } from "#components/ui/input/index.js";
  import { pageTitle } from "#lib/page-title.js";
  import {
    fetchModeration,
    fetchReports,
    moderate,
    resolveReport,
    type AggregatorModeration,
    type AggregatorReport,
    type ModerationTarget,
  } from "#lib/data/network/aggregator.js";

  // The admin token is only kept in this browser: the page is unlinked and the token is never
  // baked into the app (issue #688)
  const TOKEN_KEY = "bloknote:admin-token";
  let token = $state(browser ? (localStorage.getItem(TOKEN_KEY) ?? "") : "");
  let reports = $state<AggregatorReport[]>();
  let moderation = $state<AggregatorModeration>();
  let busy = $state(false);
  let error = $state("");

  async function load() {
    if (!token) return;
    busy = true;
    error = "";
    try {
      [reports, moderation] = await Promise.all([fetchReports(token), fetchModeration(token)]);
      if (reports === undefined || moderation === undefined) {
        error = "The moderation service did not answer. It may be unreachable or not configured.";
      } else {
        localStorage.setItem(TOKEN_KEY, token);
      }
    } catch (e) {
      error = e instanceof Error ? e.message : "Could not reach the moderation service.";
    } finally {
      busy = false;
    }
  }

  /** Acts on a report (hiding the comment or its author) and reloads: hiding resolves the
   * pending reports about the same target on the aggregator */
  async function act(action: "hide" | "unhide", target: ModerationTarget) {
    busy = true;
    error = "";
    try {
      await moderate(token, action, target);
      await load();
    } catch (e) {
      error = e instanceof Error ? e.message : "The action failed.";
    } finally {
      busy = false;
    }
  }

  async function dismiss(report: AggregatorReport) {
    busy = true;
    error = "";
    try {
      await resolveReport(token, report.id);
      reports = reports?.filter((r) => r.id !== report.id);
    } catch (e) {
      error = e instanceof Error ? e.message : "The action failed.";
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head><title>{pageTitle("Bloknote - Moderation")}</title></svelte:head>

<main class="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 py-8">
  <h1 class="text-2xl font-semibold">Comment moderation</h1>

  <form
    class="flex items-center gap-2"
    onsubmit={(event) => {
      event.preventDefault();
      void load();
    }}
  >
    <Input type="password" bind:value={token} placeholder="Admin token" aria-label="Admin token" class="flex-1" />
    <Button type="submit" disabled={busy || !token}>Load</Button>
  </form>

  {#if error}
    <p class="text-sm text-destructive">{error}</p>
  {/if}

  {#if reports !== undefined && moderation !== undefined}
    <section class="flex flex-col gap-2">
      <h2 class="text-sm font-semibold">Pending reports ({reports.length})</h2>
      {#if reports.length === 0}
        <p class="text-sm text-muted-foreground">Nothing to review.</p>
      {/if}
      {#each reports as report (report.id)}
        <div class="flex flex-col gap-1 rounded-md border p-3">
          <p class="text-sm">{report.text}</p>
          <p class="text-xs text-muted-foreground">
            {report.osm_type} {report.osm_id} · {new Date(report.created_at).toLocaleString()}
            {#if report.reporter}
              · reported by <span class="font-mono">{report.reporter}</span>
            {:else}
              · anonymous report
            {/if}
          </p>
          {#if report.reason}
            <p class="rounded bg-muted/40 p-2 text-xs">“{report.reason}”</p>
          {/if}
          <div class="flex flex-wrap gap-1.5 pt-1">
            <Button size="xs" variant="outline" disabled={busy} onclick={() => act("hide", { uri: report.uri })}>
              Hide comment
            </Button>
            <Button size="xs" variant="outline" disabled={busy} onclick={() => act("hide", { did: report.author })}>
              Hide author
            </Button>
            <Button size="xs" variant="ghost" disabled={busy} onclick={() => dismiss(report)}>Dismiss</Button>
          </div>
        </div>
      {/each}
    </section>

    <section class="flex flex-col gap-1.5">
      <h2 class="text-sm font-semibold">Hidden comments ({moderation.comments.length})</h2>
      {#if moderation.comments.length === 0}
        <p class="text-sm text-muted-foreground">None.</p>
      {/if}
      {#each moderation.comments as hidden (hidden.uri)}
        <div class="flex items-center gap-2 text-xs text-muted-foreground">
          <span class="min-w-0 flex-1 truncate font-mono">{hidden.uri}</span>
          <Button size="xs" variant="ghost" disabled={busy} onclick={() => act("unhide", { uri: hidden.uri })}>
            Unhide
          </Button>
        </div>
      {/each}
    </section>

    <section class="flex flex-col gap-1.5">
      <h2 class="text-sm font-semibold">Hidden authors ({moderation.authors.length})</h2>
      {#if moderation.authors.length === 0}
        <p class="text-sm text-muted-foreground">None.</p>
      {/if}
      {#each moderation.authors as hidden (hidden.did)}
        <div class="flex items-center gap-2 text-xs text-muted-foreground">
          <span class="min-w-0 flex-1 truncate font-mono">{hidden.did}</span>
          <Button size="xs" variant="ghost" disabled={busy} onclick={() => act("unhide", { did: hidden.did })}>
            Unhide
          </Button>
        </div>
      {/each}
    </section>
  {/if}
</main>
