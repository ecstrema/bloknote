<script lang="ts">
  import { onMount } from "svelte";
  import { page } from "$app/state";
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { Button } from "#components/ui/button/index.js";
  import { dataClient } from "#lib/data/network/data-client.js";
  import { findSlugByOsmId } from "#lib/data/osm-index.js";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import { getLocalizedName } from "#lib/data/parse/localized-name.js";
  import { getParentSlug } from "#lib/helpers/slug.js";
  import { errorText } from "#lib/helpers/errors.js";
  import { pageTitle } from "#lib/page-title.js";
  import type { DataJSON } from "@bloknote/common";

  const slug = $derived(page.params.slug ?? "");
  let nearest = $state<{ slug: string; feature: DataJSON } | undefined>();
  let searching = $state(true);
  let rebuilding = $state(false);

  /** Wipes the local SQLite database and reloads: the next load redownloads everything (issue #378) */
  async function rebuildDatabase() {
    rebuilding = true;
    try {
      await localDb.destroy();
    } finally {
      window.location.reload();
    }
  }

  // The page itself may have moved: its OSM id is found again. Otherwise walks up until a page exists.
  onMount(async () => {
    const id = page.url.searchParams.get("id");
    const movedTo = id ? await findSlugByOsmId(id, fetch, page.url) : undefined;
    if (movedTo !== undefined && (await dataClient.getNode(movedTo))) {
      await goto(resolve("/world/[...slug]", { slug: movedTo }), { replace: true });
      return;
    }

    let candidate = getParentSlug(slug);
    while (candidate !== undefined) {
      const feature = await dataClient.getNode(candidate);
      if (feature) {
        nearest = { slug: candidate, feature };
        break;
      }
      candidate = getParentSlug(candidate);
    }
    searching = false;
  });
</script>

<svelte:head>
  <title>{pageTitle("Page not found | Bloknote")}</title>
</svelte:head>

<div class="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-4 p-6">
  <h1 class="text-2xl font-semibold">
    {page.status === 404 ? "This page doesn't exist anymore" : "Something went wrong"}
  </h1>
  {#if page.status === 404}
    <p class="text-muted-foreground">
      <code class="break-all">/{slug}</code> could not be found. It may have been moved, renamed or removed.
    </p>
    {#if nearest}
      <p>
        The closest page that still exists is
        <a class="underline underline-offset-2" href={resolve("/world/[...slug]", { slug: nearest.slug })}>
          {nearest.slug === "" ? "the world" : (getLocalizedName(nearest.feature) ?? nearest.slug)}
        </a>.
      </p>
    {/if}
  {:else}
    <p class="text-muted-foreground">{page.error?.message}</p>
    <!-- Crash details for experienced users (issue #378) -->
    <details>
      <summary class="cursor-pointer text-sm text-muted-foreground underline underline-offset-2">
        Error details
      </summary>
      <pre class="mt-2 max-h-48 overflow-auto rounded bg-muted p-2 text-xs whitespace-pre-wrap">{errorText(page.error)}</pre>
    </details>
  {/if}
  {#if !searching || page.status !== 404}
    <div class="flex flex-col items-start gap-2">
      <Button href={resolve("/world/[...slug]", { slug: nearest?.slug ?? "" })}>
        {nearest ? "Go to the closest page" : "Go to the world"}
      </Button>
      {#if page.status !== 404 && localDb.hasMarker}
        <Button variant="outline" disabled={rebuilding} onclick={rebuildDatabase}>
          {rebuilding ? "Rebuilding…" : "Rebuild the local database"}
        </Button>
        <p class="text-xs text-muted-foreground">
          This deletes the data stored in this browser and redownloads it, which fixes a corrupted local database.
        </p>
      {/if}
    </div>
  {/if}
</div>
