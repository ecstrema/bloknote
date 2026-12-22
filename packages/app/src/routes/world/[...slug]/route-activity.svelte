<script lang="ts">
  import RouteLogbook from "#lib/components/route-logbook.svelte";
  import PendingSyncBadge from "#lib/components/pending-sync-badge.svelte";
  import { atproto, sameElementRef } from "#lib/data/network/atproto.svelte.js";
  import { attemptStyleOf, normalizedRatingToStars } from "@bloknote/common";
  import {
    fetchOsmBookmarks,
    fetchOsmRatings,
    fetchOsmTicks,
    type AggregatorBookmark,
    type AggregatorRating,
    type AggregatorTick,
  } from "#lib/data/network/aggregator.js";
  import { authorName } from "#lib/data/network/author-names.svelte.js";
  import { formatDate } from "#lib/helpers/format-date.js";
  import { errorMessage } from "#lib/helpers/errors.js";
  import type { LocalRatingEntry } from "#lib/data/network/atproto.svelte.js";
  import type { OsmFeature } from "osm-api";

  // The activity tab of a route (issue #524): the people who logged an ascent, the bookmarks,
  // the star ratings (issue #583) and the comments (which also stay in the overview tab)
  let { feature }: { feature: OsmFeature } = $props();

  const ref = $derived({ type: feature.type, id: feature.id });

  const localTicks = $derived(atproto.ticks.filter((t) => sameElementRef(t.subject, ref)));
  const remoteTicks = $derived(fetchOsmTicks(feature.type, feature.id));
  const localStars = $derived(atproto.stars.filter((s) => sameElementRef(s.subject, ref)));
  const remoteStars = $derived(fetchOsmBookmarks(feature.type, feature.id));
  const localRatings = $derived(atproto.ratings.filter((r) => sameElementRef(r.subject, ref)));
  const remoteRatings = $derived(fetchOsmRatings(feature.type, feature.id));

  let remoteTickData = $state<AggregatorTick[]>([]);
  let remoteBookmarkData = $state<AggregatorBookmark[]>([]);
  let remoteRatingData = $state<AggregatorRating[]>([]);
  $effect(() => {
    remoteTicks?.then((t) => (remoteTickData = t ?? []));
    remoteStars?.then((s) => (remoteBookmarkData = s ?? []));
    remoteRatings?.then((r) => (remoteRatingData = r ?? []));
  });

  interface AscentRow {
    key: string;
    author: string;
    pending: boolean;
    outcome: string;
    date: string | undefined;
  }

  function styleLabel(outcome: string | null | undefined, send?: string | null, attempt?: string | null): string {
    if (outcome === "attempt")
      // @wc-context: Ascent style group: an attempt that may not have reached the top
      // The legacy "hangdog" attempt style reads as the generic "attempt" (issue #772)
      return attemptStyleOf(attempt);
    if (outcome === "send")
      // @wc-context: Ascent style: a successful climb (a send)
      return send ?? "Send";
    // @wc-context: Ascent style of a logged climb, when the outcome is unknown
    return "Ascent";
  }

  // Own local ticks first (they may not be synced yet), then the community ones not already stored
  const ascents = $derived.by<AscentRow[]>(() => {
    const own: AscentRow[] = localTicks.map((t) => ({
      key: t.uri ?? `local-${t.localId ?? t.createdAt ?? t.climbedAt ?? t.name ?? ""}`,
      author: atproto.displayName || atproto.session?.handle || "You",
      pending: !t.uri,
      outcome: styleLabel(t.outcome, t.sendStyle, t.attemptStyle),
      date: t.climbedAt ?? t.createdAt,
    }));
    const remote = remoteTickData
      .filter((t) => !localTicks.some((local) => local.uri === t.uri))
      .map(
        (t): AscentRow => ({
          key: t.uri,
          author: authorName(t.author),
          pending: false,
          outcome: styleLabel(t.outcome, t.send_style, t.attempt_style),
          date: t.climbed_at ?? t.created_at,
        }),
      );
    return [...own, ...remote].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  });

  interface BookmarkRow {
    key: string;
    author: string;
    pending: boolean;
    date: string | undefined;
  }

  const bookmarks = $derived.by<BookmarkRow[]>(() => {
    const own: BookmarkRow[] = localStars.map((s) => ({
      key: s.uri ?? `local-${s.createdAt ?? ""}`,
      author: atproto.displayName || atproto.session?.handle || "You",
      pending: !s.uri,
      date: s.createdAt,
    }));
    const remote = remoteBookmarkData
      .filter((s) => !localStars.some((local) => local.uri === s.uri))
      .map((s): BookmarkRow => ({ key: s.uri, author: authorName(s.author), pending: false, date: s.created_at }));
    return [...own, ...remote].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  });

  interface RatingRow {
    key: string;
    author: string;
    pending: boolean;
    stars: number;
    date: string | undefined;
    /** Set on the user's own ratings, so they can be deleted (issue #612) */
    entry?: LocalRatingEntry;
  }

  // Same shape as the bookmarks: own local ratings first, then the community ones not already
  // stored. The aggregator only returns the latest rating per author (issue #583)
  const ratings = $derived.by<RatingRow[]>(() => {
    const own: RatingRow[] = localRatings.map((r) => ({
      key: r.uri ?? `local-${r.createdAt ?? ""}`,
      author: atproto.displayName || atproto.session?.handle || "You",
      pending: !r.uri,
      stars: normalizedRatingToStars(r.rating),
      date: r.createdAt,
      entry: r,
    }));
    const remote = remoteRatingData
      .filter((r) => !localRatings.some((local) => local.uri === r.uri))
      .map(
        (r): RatingRow => ({
          key: r.uri,
          author: authorName(r.author),
          pending: false,
          stars: normalizedRatingToStars(r.rating),
          date: r.created_at,
        }),
      );
    return [...own, ...remote].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  });

  // Deleting a rating needs the Atmosphere session: the button only shows on the user's own rows
  let deletingRating = $state(false);
  let ratingError = $state<string>();
  async function onDeleteRating(entry: LocalRatingEntry) {
    deletingRating = true;
    ratingError = undefined;
    try {
      await atproto.deleteRating(entry);
    } catch (error) {
      ratingError = errorMessage(error, "Could not delete the rating.");
    } finally {
      deletingRating = false;
    }
  }
</script>

<section class="flex flex-col gap-3 rounded-md border p-3.5" aria-label="Ascents">
  <h2 class="text-sm font-semibold">Ascents ({ascents.length})</h2>
  {#if ascents.length === 0}
    <p class="text-sm text-muted-foreground">No logged ascent yet.</p>
  {:else}
    <ul class="space-y-2 text-sm">
      {#each ascents as ascent (ascent.key)}
        <li class="flex flex-wrap items-center gap-2 rounded bg-muted/40 p-2">
          <span class="font-medium text-foreground">{ascent.author}</span>
          <span class="text-xs text-muted-foreground">{ascent.outcome}</span>
          {#if ascent.date}
            <span class="text-xs text-muted-foreground">{formatDate(ascent.date)}</span>
          {/if}
          {#if ascent.pending}
            <PendingSyncBadge />
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>

<section class="flex flex-col gap-3 rounded-md border p-3.5" aria-label="Bookmarks">
  <h2 class="text-sm font-semibold">Bookmarks ({bookmarks.length})</h2>
  {#if bookmarks.length === 0}
    <p class="text-sm text-muted-foreground">Nobody bookmarked this route yet.</p>
  {:else}
    <ul class="space-y-2 text-sm">
      {#each bookmarks as bookmark (bookmark.key)}
        <li class="flex flex-wrap items-center gap-2 rounded bg-muted/40 p-2">
          <span class="font-medium text-foreground">{bookmark.author}</span>
          {#if bookmark.date}
            <span class="text-xs text-muted-foreground">{formatDate(bookmark.date)}</span>
          {/if}
          {#if bookmark.pending}
            <PendingSyncBadge />
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>

<section class="flex flex-col gap-3 rounded-md border p-3.5" aria-label="Ratings">
  <h2 class="text-sm font-semibold">Ratings ({ratings.length})</h2>
  {#if ratingError}
    <p class="text-sm text-destructive">{ratingError}</p>
  {/if}
  {#if ratings.length === 0}
    <p class="text-sm text-muted-foreground">Nobody rated this route yet.</p>
  {:else}
    <ul class="space-y-2 text-sm">
      {#each ratings as rating (rating.key)}
        <li class="flex flex-wrap items-center gap-2 rounded bg-muted/40 p-2">
          <span class="font-medium text-foreground">{rating.author}</span>
          <span
            class="text-xs text-amber-500"
            aria-label="{rating.stars} of 5 stars"
            title="{rating.stars} of 5 stars"
          >
            {"★".repeat(rating.stars)}{"☆".repeat(5 - rating.stars)}
          </span>
          {#if rating.date}
            <span class="text-xs text-muted-foreground">{formatDate(rating.date)}</span>
          {/if}
          {#if rating.pending}
            <PendingSyncBadge />
          {/if}
          {#if rating.entry}
            <button
              type="button"
              class="ms-auto self-center text-muted-foreground hover:text-destructive"
              title="Remove your rating"
              aria-label="Remove your rating"
              disabled={deletingRating}
              onclick={() => onDeleteRating(rating.entry!)}
            >
              <span aria-hidden="true" class="icon-[lucide--trash-2] shrink-0 size-3.5"></span>
            </button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>

<!-- The comments also stay in the overview tab (issue #524) -->
<RouteLogbook {feature} />
