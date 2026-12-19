<script lang="ts">
  import { resolve } from "$app/paths";
  import { getFeature, uploadChangeset } from "osm-api";
  import { Button } from "#components/ui/button/index.js";
  import { getAppState } from "#lib/data/app-state.js";
  import { pageTitle } from "#lib/page-title.js";
  import { apiUrl } from "#lib/data/network/api-url.js";
  import { tryOverpassInstances } from "@bloknote/common";
  import { matchesWorldClimbingQuery } from "../edit-map/world-points";

  interface DiagnosticEntry {
    type: "node" | "way" | "relation";
    id: number;
    name?: string | null;
    lon?: number;
    lat?: number;
    path?: string;
  }

  interface PipelineDiagnostics {
    generatedAt: string;
    outsideRegions: DiagnosticEntry[];
    duplicatePaths: DiagnosticEntry[];
    noCoordinates: DiagnosticEntry[];
  }

  /** What the live OSM data says about an impacted place, queried when the page opens (issue #420) */
  type LiveStatus = "unchanged" | "gone" | "notClimbing" | "moved";

  const STATUS_LABELS: Record<LiveStatus, string> = {
    unchanged: "Still affected",
    gone: "Deleted from OSM",
    notClimbing: "No longer tagged as climbing",
    moved: "Moved, may now be inside a region",
  };

  let diagnostics = $state<PipelineDiagnostics>();
  let loadError = $state("");
  /** Live element state by `type/id`: coordinates and whether the tags still match the climbing query */
  let live = $state<Record<string, { lon: number; lat: number; climbing: boolean }> | undefined>();
  let verifying = $state(false);
  let verifyError = $state("");

  /** Deleting a duplicate directly from this page (logged in with OSM) */
  const appState = getAppState();
  let deletedKeys = $state<string[]>([]);
  let deletingKey = $state<string>();
  let deleteError = $state("");

  pageTitle("Bloknote - Pipeline diagnostics");

  const outsideRegionsRaw = $derived((diagnostics?.outsideRegions ?? []).filter(notDeleted));
  const duplicatePathsRaw = $derived((diagnostics?.duplicatePaths ?? []).filter(notDeleted));
  const noCoordinatesRaw = $derived((diagnostics?.noCoordinates ?? []).filter(notDeleted));
  const totalIssues = $derived(outsideRegionsRaw.length + duplicatePathsRaw.length + noCoordinatesRaw.length);

  /** Entries deleted from OSM directly from this page no longer show up */
  function notDeleted(entry: DiagnosticEntry): boolean {
    return !deletedKeys.includes(key(entry));
  }

  /** Once the live OSM verification ran, entries it proved fixed are no longer shown (issue #420) */
  function affected(entries: DiagnosticEntry[]): DiagnosticEntry[] {
    return live ? entries.filter((entry) => statusOf(entry) === "unchanged") : entries;
  }

  const outsideRegions = $derived(affected(outsideRegionsRaw));
  const duplicatePaths = $derived(affected(duplicatePathsRaw));
  const noCoordinates = $derived(affected(noCoordinatesRaw));
  const hasIssues = $derived(outsideRegions.length + duplicatePaths.length + noCoordinates.length > 0);

  function key(entry: DiagnosticEntry): string {
    return `${entry.type}/${entry.id}`;
  }

  /** Status of one entry against the live data: the issue may already have been fixed (issue #420) */
  function statusOf(entry: DiagnosticEntry): LiveStatus {
    const current = live?.[key(entry)];
    if (!current) return diagnostics && live ? "gone" : "unchanged";
    if (!current.climbing) return "notClimbing";
    if (
      entry.lon !== undefined &&
      entry.lat !== undefined &&
      (Math.abs(current.lon - entry.lon) > 0.001 || Math.abs(current.lat - entry.lat) > 0.001)
    ) {
      return "moved";
    }
    return "unchanged";
  }

  const stillAffected = $derived(
    [...outsideRegionsRaw, ...duplicatePathsRaw, ...noCoordinatesRaw].filter((entry) => statusOf(entry) === "unchanged")
      .length,
  );

  function osmLink(entry: DiagnosticEntry): string {
    return `https://www.openstreetmap.org/${entry.type}/${entry.id}`;
  }

  function osmEditLink(entry: DiagnosticEntry): string {
    return `https://www.openstreetmap.org/edit?${entry.type}/${entry.id}`;
  }

  /** App page of a duplicate: both colliding elements share the path, so the page exists.
   * Some generated slugs carry stray slashes (empty names): they would break resolve(). */
  function appUrl(entry: DiagnosticEntry): string | undefined {
    const slug = entry.path?.replace(/^\/?world\/?/, "").replace(/\/+$/, "");
    return slug ? resolve("/world/[...slug]", { slug }) : undefined;
  }

  async function loadDiagnostics() {
    loadError = "";
    diagnostics = undefined;
    live = undefined;
    try {
      const res = await fetch(apiUrl("", "diagnostics.json"));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      diagnostics = (await res.json()) as PipelineDiagnostics;
    } catch (error) {
      loadError = error instanceof Error ? error.message : String(error);
    }
  }

  /** Re-queries every impacted place from OSM (issue #420): a fix may have landed since the build */
  async function verifyAgainstOsm() {
    if (!diagnostics || verifying) return;
    verifying = true;
    verifyError = "";
    try {
      const entries = [...outsideRegionsRaw, ...duplicatePathsRaw, ...noCoordinatesRaw];
      const result: Record<string, { lon: number; lat: number; climbing: boolean }> = {};
      // Overpass answers with the current state of each element: deleted ones are simply missing
      const BATCH = 500;
      for (let start = 0; start < entries.length; start += BATCH) {
        const batch = entries.slice(start, start + BATCH);
        const byType = {
          node: batch.filter((e) => e.type === "node").map((e) => e.id),
          way: batch.filter((e) => e.type === "way").map((e) => e.id),
          relation: batch.filter((e) => e.type === "relation").map((e) => e.id),
        };
        const selectors = (["node", "way", "relation"] as const)
          .filter((t) => byType[t].length > 0)
          .map((t) => `${t}(id:${byType[t].join(",")});`)
          .join("");
        const query = `[out:json][timeout:60];${selectors}out center tags;`;
        const data = await tryOverpassInstances(async (endpoint) => {
          const res = await fetch(endpoint, {
            method: "POST",
            body: query,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
          if (!res.ok) throw new Error(`Overpass error ${res.status}`);
          return res.json();
        });
        const elements = data.elements as {
          type: DiagnosticEntry["type"];
          id: number;
          lat?: number;
          lon?: number;
          center?: { lat: number; lon: number };
          tags?: Record<string, string>;
        }[];
        for (const el of elements) {
          const coordinates =
            el.type === "node" && el.lon !== undefined && el.lat !== undefined
              ? { lon: el.lon, lat: el.lat }
              : el.center;
          if (!coordinates) continue;
          result[`${el.type}/${el.id}`] = {
            lon: coordinates.lon,
            lat: coordinates.lat,
            climbing: matchesWorldClimbingQuery(el.tags ?? {}),
          };
        }
      }
      live = result;
    } catch (error) {
      verifyError = error instanceof Error ? error.message : String(error);
    } finally {
      verifying = false;
    }
  }

  /** Deletes a duplicated element from OSM directly (case 3 of the duplicate-path report) */
  async function deleteEntry(entry: DiagnosticEntry) {
    const label = entry.name || `${entry.type}/${entry.id}`;
    if (!confirm(`Delete ${label} (${entry.type}/${entry.id}) from OpenStreetMap? This cannot be undone.`)) return;
    deletingKey = key(entry);
    deleteError = "";
    try {
      const [feature] = await getFeature(entry.type, entry.id);
      await uploadChangeset(
        {
          comment: `Delete duplicated ${entry.type} ${label}`,
          created_by: "Bloknote",
          hashtags: "#bloknote",
          url: "https://bloknote.org/",
        },
        { create: [], modify: [], delete: [feature] },
      );
      deletedKeys = [...deletedKeys, key(entry)];
    } catch (error) {
      deleteError = error instanceof Error ? error.message : String(error);
    } finally {
      deletingKey = undefined;
    }
  }

  $effect(() => {
    void loadDiagnostics();
  });

  $effect(() => {
    if (diagnostics && live === undefined && !loadError) void verifyAgainstOsm();
  });
</script>

<svelte:head><title>{pageTitle("Bloknote - Pipeline diagnostics")}</title></svelte:head>

<main class="w-full px-4 py-8">
  <h1 class="text-2xl font-semibold">Pipeline diagnostics</h1>
  <p class="mt-2 text-sm text-muted-foreground">
    Places where the data generation pipeline could not produce a correct entry (issue #420). Every
    place is re-queried from OSM when the page opens: fixed places are hidden, a fix may have
    already landed since the build.
  </p>
  <p class="mt-1 text-sm text-muted-foreground">
    For the tagging diagnostics scanned over the whole dataset, see
    <a class="text-primary hover:underline" href={resolve("/diagnostics/tagging")}>Tagging diagnostics</a>.
  </p>

  {#if loadError}
    <div class="mt-6 rounded-md border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">
      Failed to load the diagnostics: {loadError}
    </div>
  {:else if !diagnostics}
    <p class="mt-6 text-sm text-muted-foreground">Loading…</p>
  {:else}
    <div class="mt-6 flex flex-wrap items-center gap-3 text-sm">
      <span class="text-muted-foreground">Generated {new Date(diagnostics.generatedAt).toLocaleString()}</span>
      {#if live}
        <span class="font-medium">{stillAffected} still affected</span>
        {#if totalIssues - stillAffected > 0}
          <span class="text-muted-foreground">{totalIssues - stillAffected} fixed since the build</span>
        {/if}
      {/if}
      {#if hasIssues}
        <Button size="sm" variant="outline" onclick={() => void verifyAgainstOsm()} disabled={verifying}>
          {verifying ? "Verifying…" : "Verify again"}
        </Button>
      {/if}
    </div>
    {#if verifyError}
      <div class="mt-3 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
        Verification failed: {verifyError}
      </div>
    {/if}
    {#if deleteError}
      <div class="mt-3 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
        Deletion failed: {deleteError}
      </div>
    {/if}

    {#if !hasIssues}
      <div class="mt-6 rounded-md border p-4 text-sm">
        {#if live && totalIssues > 0}
          All {totalIssues} issues from the build were already fixed in OSM. 🎉
        {:else}
          No known issues. 🎉
        {/if}
      </div>
    {:else}
      {#each
        [
          {
            title: "Outside every region",
            hint: "Skipped by the build: no region boundary covers them yet. Fix the position in OSM, or add a boundary in the editor.",
            entries: outsideRegions,
            showApp: false,
          },
          {
            title: "Duplicate paths",
            hint: "Two elements share the same slug in their parent: the last one wins. Disambiguate the names in OSM.",
            entries: duplicatePaths,
            showApp: true,
          },
          {
            title: "No coordinates",
            hint: "The element has no representative position (empty relation or missing geometry).",
            entries: noCoordinates,
            showApp: false,
          },
        ] as section (section.title)}
        {#if section.entries.length > 0}
          <section class="mt-8">
            <h2 class="text-lg font-medium">{section.title} ({section.entries.length})</h2>
            <p class="mt-1 text-sm text-muted-foreground">{section.hint}</p>
            <ul class="mt-3 flex flex-col gap-2">
              {#each section.entries as entry, index (key(entry) + index)}
                {@const current = live?.[key(entry)]}
                {@const entryStatus = statusOf(entry)}
                <li class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-sm">
                  <a class="font-medium hover:underline" href={osmLink(entry)} target="_blank" rel="noreferrer">
                    {entry.name || `${entry.type}/${entry.id}`}
                  </a>
                  <span class="text-muted-foreground">{entry.type}/{entry.id}</span>
                  {#if live}
                    <span
                      class={entryStatus === "unchanged"
                        ? "rounded-full bg-amber-500/15 px-2 py-0.5 text-xs text-amber-700 dark:text-amber-400"
                        : "rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-700 dark:text-emerald-400"}
                    >
                      {STATUS_LABELS[entryStatus]}
                    </span>
                  {/if}
                  {#if current}
                    <a
                      class="text-muted-foreground hover:underline"
                      href={`https://www.openstreetmap.org/#map=16/${current.lat}/${current.lon}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {current.lat.toFixed(5)}, {current.lon.toFixed(5)}
                    </a>
                  {:else if entry.lon !== undefined && entry.lat !== undefined}
                    <span class="text-muted-foreground">
                      {entry.lat.toFixed(5)}, {entry.lon.toFixed(5)}
                    </span>
                  {/if}
                  <span class="ms-auto flex items-center gap-2">
                    {#if section.showApp && appUrl(entry)}
                      <a class="text-sm text-primary hover:underline" href={appUrl(entry)}>Open in app</a>
                    {/if}
                    {#if section.title === "Outside every region"}
                      <a class="text-sm text-primary hover:underline" href={resolve("/edit-map")}>Boundary editor</a>
                    {/if}
                    {#if section.title === "Duplicate paths"}
                      {#if appState.osmUser.loggedIn}
                        <button
                          type="button"
                          class="text-sm text-destructive hover:underline disabled:cursor-wait disabled:opacity-50"
                          disabled={deletingKey !== undefined}
                          onclick={() => deleteEntry(entry)}
                        >
                          {deletingKey === key(entry) ? "Deleting…" : "Delete from OSM"}
                        </button>
                      {:else}
                        <button type="button" class="text-sm text-muted-foreground hover:underline" onclick={() => appState.osmUser.login()}>
                          Log in to delete
                        </button>
                      {/if}
                    {/if}
                    <a
                      class="text-sm text-primary hover:underline"
                      href={osmEditLink(entry)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Fix in OSM
                    </a>
                  </span>
                </li>
              {/each}
            </ul>
          </section>
        {/if}
      {/each}
    {/if}
  {/if}
</main>
