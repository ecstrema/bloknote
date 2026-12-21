<script lang="ts">
  import { Button } from "#components/ui/button/index.js";
  import * as Dialog from "#components/ui/dialog/index.js";
  import { Textarea } from "#components/ui/textarea/index.js";
  import { getNameOSM } from "@bloknote/osm-climbing";
  import type { OsmFeature } from "osm-api";
  import plural from "../../../locales/plural.js";
  import { createdRelationIsRecoverable } from "./created-relations.js";

  import { Progress } from "#components/ui/progress/index.js";
  import { getAppState } from "#lib/data/app-state.js";
  import { SvelteSet } from "svelte/reactivity";
  import { untrack } from "svelte";

  import { describeChangeset } from "./changeset-comment.ts";

  const appState = getAppState();
  let open = $state(false);
  let comment = $state("");
  let error = $state<string>();
  /** The auto-generated comment the textarea currently mirrors: while the user has not edited it,
   * it keeps following the changes — deleting one refreshes it (issue #698) */
  let autoComment = $state("");

  const detailedChanges = $derived(appState.osmUser.getDetailedChanges());

  /** The changes picked for the next changeset: all of them by default (issue #400) */
  let selected = $state(new SvelteSet<string>());

  /** Above this many picked changes the user must explain what they did (issue #400) */
  const AUTO_COMMENT_LIMIT = 5;

  const commentMissing = $derived(selected.size > AUTO_COMMENT_LIMIT && comment.trim().length < 10);

  /** Continents touched by the pending changes: pushing edits from several distant places at
   * once looks suspicious to moderators and may get the changeset flagged (issue #399).
   * Cliffs and way nodes live outside of the data tree: their slugs carry no region (issue #473). */
  const NON_REGIONAL_SLUG = /^(cliff|rock|way-node)\//;
  const continents = $derived(
    new Set([...appState.osmUser.changes.keys()].filter((slug) => !NON_REGIONAL_SLUG.test(slug)).map((slug) => slug.split("/")[0])),
  );

  $effect(() => {
    if (open) {
      untrack(() => {
        // Everything is checked for the first changeset; the user can uncheck parts to push later
        selected = new SvelteSet(appState.osmUser.changes.keys());
        // A deterministic summary of the changes prefills the comment; the user edits or clears it (issue #666)
        comment = describeChangeset(appState.osmUser.getDetailedChanges(), appState.osmUser.changes);
      });
    }
  });

  $effect(() => {
    if (!open) return;
    // Reverting a change while the dialog is open must refresh the summary, unless the user has
    // already edited the comment by hand (issue #698)
    const next = describeChangeset(detailedChanges, appState.osmUser.changes);
    if (comment === autoComment) comment = next;
    autoComment = next;
  });

  /**
   * Created relations the static data rebuild cannot recover would be lost on the next data
   * rebuild. Relations recovered through the member walk of a relation that already exists in OSM
   * need no position of their own, and the top of a chain of new relations is recovered as soon as
   * it holds a child with a position (issue #561). Everything else — a chain of new relations
   * rooted directly in a region whose children all lack a position — cannot be recovered.
   */
  function getUnplaceableCreatedRelations(): string[] {
    const names: string[] = [];
    for (const [slug, changedFeature] of appState.osmUser.changes) {
      if (!selected.has(slug)) continue;
      const final = changedFeature.final;
      if (!final || final.type !== "relation" || final.id >= 0) continue;
      const created = (type: "node" | "way" | "relation", id: number): OsmFeature | undefined =>
        [...appState.osmUser.changes.values()].find((change) => change.final?.type === type && change.final?.id === id)
          ?.final;
      if (createdRelationIsRecoverable(slug, (s) => appState.tree.getReactiveNode(s), created)) continue;
      names.push(getNameOSM(final.tags ?? {}) || slug);
    }
    return names;
  }

  /** New routes are placed near existing ones or at the map center; if that failed they sit at the (0,0) default (issue #5) */
  function getUnplacedCreatedNodes(): string[] {
    const names: string[] = [];
    for (const [slug, changedFeature] of appState.osmUser.changes) {
      if (!selected.has(slug)) continue;
      const final = changedFeature.final;
      if (!final || final.type !== "node" || final.id >= 0) continue;
      if (final.lat !== 0 || final.lon !== 0) continue;
      names.push(getNameOSM(final.tags ?? {}) || slug);
    }
    return names;
  }

  /** Names of the cliff and boulder changes, which live outside of the data tree (issue #473) */
  function cliffDisplayName(slug: string, featureMeta: { tags?: Record<string, string>; type?: string } | undefined): string | undefined {
    if (!NON_REGIONAL_SLUG.test(slug) || slug.startsWith("way-node/")) return undefined;
    const natural = featureMeta?.tags?.natural;
    const base = natural === "rock" || natural === "stone" || featureMeta?.tags?.climbing === "boulder" ? "Boulder" : "Cliff";
    const name = getNameOSM(featureMeta?.tags ?? {});
    if (name) return `${base}: ${name}`;
    return featureMeta?.type === "way" ? `${base} line` : `${base} point`;
  }

  async function submit() {
    error = undefined;
    const unplaceable = getUnplaceableCreatedRelations();
    if (unplaceable.length > 0) {
      error =
        `${plural(unplaceable.length, ["# empty relation cannot be submitted", "# empty relations cannot be submitted"])}: ` +
        `${unplaceable.join(", ")}. Add routes or sectors to them or to their parent sector, or move them inside an existing area — ` +
        `a chain of new relations placed directly in a region, with no child holding a position, would be lost on the next data rebuild.`;
      return;
    }
    const unplaced = getUnplacedCreatedNodes();
    if (unplaced.length > 0) {
      error =
        `${plural(unplaced.length, ["# route has no position yet", "# routes have no position yet"])}: ` +
        `${unplaced.join(", ")}. Drag their marker on the map or the topo image to a real location before submitting — ` +
        `routes cannot be uploaded at (0, 0).`;
      return;
    }
    if (selected.size === 0) return;
    try {
      await appState.osmUser.submitChanges(comment, new Set(selected));
      comment = "";
      open = false;
    } catch (reason) {
      error = reason instanceof Error ? reason.message : "Could not submit changes";
    }
  }

  $effect(() => {
    if (appState.osmUser.changes.size === 0) open = false;
  });
</script>

{#if appState.osmUser.changes.size}
  <Dialog.Root bind:open>
    <Dialog.DialogTrigger>
      <Button
        class="fixed bottom-5 right-5 z-20 shadow-lg ring-2 ring-primary/30"
        aria-label="Review pending edits and save them to OpenStreetMap"
      >
        <span class="icon-[lucide--upload] shrink-0 size-4"></span>
        <span>Save</span>
        <span class="text-xs">{appState.osmUser.changes.size}</span>
      </Button>
    </Dialog.DialogTrigger>
    <Dialog.Content>
      <Dialog.Header>
        <Dialog.Title>Pending edits</Dialog.Title>
        <Dialog.Description>
          {plural(selected.size, ["# feature modified", "# features modified"])}, all checked for the next
          changeset — uncheck what should be pushed later
        </Dialog.Description>
      </Dialog.Header>

      {#if continents.size > 1}
        <div
          class="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
        >
          <p class="flex items-start gap-1.5 font-medium">
            <span aria-hidden="true" class="icon-[lucide--triangle-alert] shrink-0 size-3.5"></span>
            These edits span {plural(continents.size, ["# continent", "# continents"])}:
            {[...continents].join(", ")}
          </p>
          <p class="mt-1">
            Moderators often flag changesets touching several distant places at once. Uncheck everything but one
            continent, push, then repeat — each push becomes its own changeset.
          </p>
        </div>
      {/if}

      <ul class="my-3 max-h-[45vh] space-y-2.5 overflow-y-auto pr-1 text-sm">
        {#each appState.osmUser.changes as [slug, changedFeature] (slug)}
          {@const diff = detailedChanges.get(slug)}
          {@const featureMeta = changedFeature.final ?? changedFeature.initial}
          {@const displayName =
            getNameOSM(changedFeature.final?.tags ?? changedFeature.initial?.tags ?? {}) ||
            cliffDisplayName(slug, featureMeta) ||
            "Unnamed feature"}
          <li class="rounded-md border p-2.5">
            <div class="flex items-start justify-between gap-2">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-1.5">
                  <input
                    type="checkbox"
                    class="size-3.5 accent-primary"
                    aria-label="Include {displayName} in the next changeset"
                    checked={selected.has(slug)}
                    onchange={(e) =>
                      e.currentTarget.checked ? selected.add(slug) : selected.delete(slug)}
                  />
                  <span
                    class={diff === "created"
                      ? "rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                      : diff === "deleted"
                        ? "rounded bg-destructive/15 px-1.5 py-0.5 text-[11px] font-medium text-destructive"
                        : "rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300"}
                  >
                    {diff === "created" ? "Created" : diff === "deleted" ? "Deleted" : "Modified"}
                  </span>
                  <strong class="truncate">{displayName}</strong>
                  {#if featureMeta}
                    <span class="text-xs text-muted-foreground">{featureMeta.type}/{featureMeta.id}</span>
                  {/if}
                </div>
                <p class="truncate text-xs text-muted-foreground">{slug}</p>
              </div>
              {#if appState.tree.getReactiveNode(slug)}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  title="Revert changes to {displayName}"
                  aria-label="Revert changes to {displayName}"
                  onclick={() => appState.resetFeature(slug)}
                >
                  <span class="icon-[lucide--trash-2] shrink-0 size-4"></span>
                </Button>
              {:else if NON_REGIONAL_SLUG.test(slug) && !slug.startsWith("way-node/")}
                <!-- Cliffs and boulders live outside of the data tree: they are reverted as a
                     whole, points included (issue #473) -->
                <Button
                  variant="ghost"
                  size="icon-xs"
                  title="Revert changes to {displayName}"
                  aria-label="Revert changes to {displayName}"
                  onclick={() => appState.revertCliffChange(slug)}
                >
                  <span class="icon-[lucide--trash-2] shrink-0 size-4"></span>
                </Button>
              {/if}
            </div>

            {#if diff === "created" && changedFeature.final}
              <div class="mt-2 space-y-0.5 border-t pt-1.5 font-mono text-xs">
                {#each Object.entries(changedFeature.final.tags ?? {}) as [k, v] (k)}
                  <div class="text-emerald-700 dark:text-emerald-300">+ {k} = {v}</div>
                {/each}
                {#if changedFeature.final.type === "relation"}
                  <div class="text-muted-foreground">{plural(changedFeature.final.members.length, ["# member", "# members"])}</div>
                {/if}
                {#if changedFeature.final.type === "way"}
                  <div class="text-muted-foreground">{plural(changedFeature.final.nodes.length, ["# point", "# points"])}</div>
                {/if}
              </div>
            {:else if diff === "deleted" && changedFeature.initial}
              <div class="mt-2 space-y-0.5 border-t pt-1.5 font-mono text-xs">
                {#each Object.entries(changedFeature.initial.tags ?? {}) as [k, v] (k)}
                  <div class="text-destructive line-through">- {k} = {v}</div>
                {/each}
              </div>
            {:else if diff && typeof diff === "object"}
              {@const tagDiffs = Object.entries(diff.get("tags") ?? {})}
              {@const latDiff = diff.get("lat")}
              {@const lonDiff = diff.get("lon")}
              {@const membersDiff = diff.get("members")}
              {@const nodesDiff = diff.get("nodes")}
              <div class="mt-2 space-y-0.5 border-t pt-1.5 font-mono text-xs">
                {#each tagDiffs as [key, change] (key)}
                  {#if change}
                    <div class="flex flex-wrap items-baseline gap-1">
                      <span class="font-semibold">{key}:</span>
                      {#if change.initial !== undefined}
                        <span class="text-destructive line-through">{change.initial}</span>
                      {/if}
                      {#if change.initial !== undefined && change.final !== undefined}
                        <span class="text-muted-foreground">→</span>
                      {/if}
                      {#if change.final !== undefined}
                        <span class="text-emerald-700 dark:text-emerald-300">{change.final}</span>
                      {/if}
                    </div>
                  {/if}
                {/each}
                {#if latDiff || lonDiff}
                  {@const nextLat =
                    latDiff?.final ?? (changedFeature.final?.type === "node" ? changedFeature.final.lat : undefined)}
                  {@const nextLon =
                    lonDiff?.final ?? (changedFeature.final?.type === "node" ? changedFeature.final.lon : undefined)}
                  <div class="text-muted-foreground">
                    Coordinates moved ({nextLat?.toFixed(5) ?? ""}, {nextLon?.toFixed(5) ?? ""})
                  </div>
                {/if}
                {#if membersDiff}
                  <div class="text-muted-foreground">
                    Members: {membersDiff.initial.length} → {membersDiff.final.length}
                  </div>
                {/if}
                {#if nodesDiff}
                  <div class="text-muted-foreground">
                    Points: {nodesDiff.initial.length} → {nodesDiff.final.length}
                  </div>
                {/if}
              </div>
            {/if}
          </li>
        {/each}
      </ul>
      <label class="block text-sm font-medium" for="osm-comment">
        Comment {selected.size > AUTO_COMMENT_LIMIT ? '(required — explain your changes)' : '(optional)'}
      </label>
      <Textarea id="osm-comment" bind:value={comment} placeholder="Leave a comment" class="mt-2" maxlength={255} />

      {#if commentMissing}
        <p class="mt-2 text-xs text-muted-foreground">
          With more than {AUTO_COMMENT_LIMIT} changes, mappers reviewing the changeset need a short explanation of
          what you did and why.
        </p>
      {/if}

      {#if error}<p class="mt-2 text-sm text-destructive">{error}</p>{/if}
      <Dialog.Footer>
        <!-- Back to the data as it was before any edit, whatever was restored after reloads -->
        <Button
          variant="destructive"
          class="sm:mr-auto"
          disabled={!!appState.osmUser.submitting}
          onclick={() => {
            if (confirm("Discard all your pending edits? The page reloads with the data as it was before them.")) {
              void appState.osmUser.discardAll();
            }
          }}
        >
          Discard all
        </Button>
        <Dialog.Close>
          {#snippet child({ props })}
            <Button {...props} variant="outline">Cancel</Button>
          {/snippet}
        </Dialog.Close>
        <Button
          onclick={submit}
          disabled={selected.size === 0 || commentMissing || !!appState.osmUser.submitting || !appState.osmUser.loggedIn}
        >
          {appState.osmUser.submitting ? "Saving..." : `Save ${selected.size} to OpenStreetMap`}
        </Button>
      </Dialog.Footer>
      {#if appState.osmUser.submitting}
        <Progress class="mt-2" value={appState.osmUser.submitting.step} max={appState.osmUser.submitting.total} />
      {/if}
    </Dialog.Content>
  </Dialog.Root>
{/if}
