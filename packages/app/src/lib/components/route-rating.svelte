<script lang="ts">
  import { atproto, sameElementRef } from "#lib/data/network/atproto.svelte.js";
  import { errorMessage } from "#lib/helpers/errors.js";
  import {
    fetchOsmSummary,
    type AggregatorSummary,
  } from "#lib/data/network/aggregator.js";
  import { loginPrompt } from "#lib/data/login-prompt.svelte.js";
  import {
    normalizedRatingToStars,
    starsToNormalizedRating,
    type OsmElementRef,
  } from "@bloknote/common";
  import type { OsmFeature } from "osm-api";

  let {
    feature,
    community = false,
    /** Opens the route activity tab when the ascents flag is clicked (issue #525) */
    onshowactivity,
  }: {
    feature: OsmFeature;
    community?: boolean;
    onshowactivity?: () => void;
  } = $props();

  let busy = $state(false);
  let error = $state<string>();
  /** The star the pointer is on: a gray preview of the vote is drawn up to it (issue #498) */
  let hover = $state<number>();
  /** Community stats updated in place when the user votes, without re-querying the aggregator.
   *  Tagged with the rated element: navigating between climbs reuses this component, so an
   *  untagged vote would leak into the next climb's stats (issue #584) */
  let override = $state<{
    ref: OsmElementRef;
    count: number;
    average: number | null;
  }>();

  const ref = $derived({ type: feature.type, id: feature.id });
  const rating = $derived(
    atproto.ratings.find((r) => sameElementRef(r.subject, ref)),
  );
  const personalStars = $derived(
    rating ? normalizedRatingToStars(rating.rating, 5) : 0,
  );

  /** Community stats fetched from the aggregator (issue #479): undefined while loading or offline */
  const summary = $derived(
    community ? fetchOsmSummary(feature.type, feature.id) : undefined,
  );
  /** Also tagged with the element, for the same reuse reason as `override` (issue #584) */
  let summaryData = $state<{ ref: OsmElementRef; data: AggregatorSummary }>();
  $effect(() => {
    summaryData = undefined;
    if (!summary) return;
    const currentRef = ref;
    let cancelled = false;
    summary
      .then((s) => {
        if (!cancelled && s) summaryData = { ref: currentRef, data: s };
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  });

  const currentSummary = $derived(
    summaryData && sameElementRef(summaryData.ref, ref)
      ? summaryData.data
      : undefined,
  );
  const stats = $derived(
    override && sameElementRef(override.ref, ref)
      ? override
      : currentSummary?.ratings,
  );
  /** The community average in stars, fractional so a bar can show 3.24 stars (issue #498) */
  const averageStars = $derived(
    stats && stats.count > 0 && stats.average != null
      ? (stats.average / 120) * 5
      : undefined,
  );
  /** The stars actually filled: the personal rating, or the community average when unrated */
  const filledStars = $derived(rating ? personalStars : (averageStars ?? 0));

  /** How much of `star` is covered by a fill reaching `value` stars (stars are 1-based) */
  function fraction(star: number, value: number): number {
    return Math.max(0, Math.min(1, value - (star - 1)));
  }

  /**
   * Updates the shown average and count in place (issue #498): the user's own vote is part of
   * the community stats, so a change just moves the average instead of querying the aggregator.
   */
  function applyVote(value: number | null) {
    if (!stats) return;
    const { count, average } = stats;
    const previous = rating?.rating ?? null;
    const next = value === null ? null : starsToNormalizedRating(value, 5);
    if (count === 0 || average == null) {
      // No community ratings yet: a vote creates the only one
      override =
        value === null
          ? { ref, count: 0, average: null }
          : { ref, count: 1, average: next };
    } else if (previous === null && next !== null) {
      override = {
        ref,
        count: count + 1,
        average: (average * count + next) / (count + 1),
      };
    } else if (value === null) {
      const remaining = count - 1;
      override = {
        ref,
        count: remaining,
        average:
          remaining === 0 ? null : (average * count - previous!) / remaining,
      };
    } else {
      override = {
        ref,
        count,
        average: (average * count - previous! + next!) / count,
      };
    }
  }

  async function onSetRating(value: number) {
    error = undefined;
    busy = true;
    const before = override;
    applyVote(value);
    try {
      await atproto.addRating(feature, starsToNormalizedRating(value, 5));
    } catch (e) {
      override = before;
      error = errorMessage(e, "Could not save rating");
    } finally {
      busy = false;
    }
  }

  async function onDeleteRating() {
    if (!rating) return;
    error = undefined;
    busy = true;
    const before = override;
    applyVote(null);
    try {
      await atproto.deleteRating(rating);
    } catch (e) {
      override = before;
      error = errorMessage(e, "Could not delete rating");
    } finally {
      busy = false;
    }
  }
</script>

<!-- @wc-context: Star rating of a climb (1 to 5 stars), not the climbing grade -->
<div
  class="group/rating flex items-center gap-0.5"
  role="group"
  aria-label="Rating"
  onmouseleave={() => (hover = undefined)}
>
  {#snippet starPath(kind: "outline" | "fill")}
    <svg viewBox="0 0 24 24" class="shrink-0 size-4" aria-hidden="true">
      <path
        d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"
        fill={kind === "fill" ? "currentColor" : "none"}
        stroke={kind === "fill" ? "none" : "currentColor"}
        stroke-width="2"
        stroke-linejoin="round"
      ></path>
    </svg>
  {/snippet}
  {#each [1, 2, 3, 4, 5] as star (star)}
    <button
      type="button"
      class="p-0.5 transition-transform group-hover/rating:scale-110"
      class:cursor-pointer={atproto.configured}
      title={atproto.configured
        ? `Rate ${star} star${star === 1 ? "" : "s"}`
        : "Connect Atmosphere to rate"}
      aria-label={atproto.configured
        ? `Rate ${star} star${star === 1 ? "" : "s"}`
        : "Connect Atmosphere to rate"}
      disabled={busy}
      onmouseenter={() => (hover = star)}
      onfocus={() => (hover = star)}
      onblur={() => (hover = undefined)}
      onclick={() => {
        // Not connected: offer the shared Atmosphere login like the other ATProto entry points
        // (issue #426)
        if (!atproto.configured) loginPrompt.open("atproto");
        else void onSetRating(star);
      }}
    >
      <!-- Layered stars: the outline base, the amber fill clipped to the shown rating, and the
           gray hover preview clipped to the hovered star on top (issue #498) -->
      <span class="relative block size-4">
        <span class="absolute inset-0 text-muted-foreground">
          {@render starPath("outline")}
        </span>
        {#if fraction(star, filledStars) > 0}
          <span
            class="absolute inset-y-0 start-0 overflow-hidden"
            style:width="{fraction(star, filledStars) * 100}%"
          >
            <span class="block size-4 text-amber-500">
              {@render starPath("fill")}
            </span>
          </span>
        {/if}
        {#if hover !== undefined && fraction(star, hover) > 0}
          <span
            class="absolute inset-y-0 start-0 overflow-hidden"
            style:width="{fraction(star, hover) * 100}%"
          >
            <span class="block size-4 text-muted-foreground">
              {@render starPath("fill")}
            </span>
          </span>
        {/if}
      </span>
    </button>
  {/each}
  {#if rating && atproto.configured}
    <!-- Always present on touch devices, hover-only where a mouse exists (issue #498) -->
    <button
      type="button"
      class="hidden shrink-0 self-center text-muted-foreground max-md:block group-hover/rating:block hover:text-destructive"
      title="Remove your rating"
      aria-label="Remove your rating"
      disabled={busy}
      onclick={onDeleteRating}
    >
      <span aria-hidden="true" class="icon-[lucide--x] shrink-0 size-3.5"
      ></span>
    </button>
  {/if}
  {#if stats && averageStars !== undefined}
    <!-- Community average and vote count from the aggregator (issues #479, #498) -->
    <span
      class="ms-1 flex items-center gap-1 text-xs text-muted-foreground"
      title="{stats.count} rating{stats.count === 1
        ? ''
        : 's'} from the community"
    >
      <span class="tabular-nums">{averageStars.toFixed(2)}</span>
      <span>from {stats.count} vote{stats.count === 1 ? "" : "s"}</span>
    </span>
  {/if}
  {#if currentSummary && currentSummary.ticks.count > 0}
    <!-- How many people logged an ascent (issue #479): clicking it opens the activity tab (issue #525) -->
    {#snippet ascentCount(count: number)}
      <span aria-hidden="true" class="icon-[lucide--flag] shrink-0 size-3.5"
      ></span>
      <span class="tabular-nums">{count}</span>
    {/snippet}
    {#if onshowactivity}
      <button
        type="button"
        class="flex cursor-pointer items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground"
        title="{currentSummary.ticks.count} logged ascent{currentSummary.ticks
          .count === 1
          ? ''
          : 's'}"
        onclick={onshowactivity}
      >
        {@render ascentCount(currentSummary.ticks.count)}
      </button>
    {:else}
      <span
        class="flex items-center gap-0.5 text-xs text-muted-foreground"
        title="{currentSummary.ticks.count} logged ascent{currentSummary.ticks
          .count === 1
          ? ''
          : 's'}"
      >
        {@render ascentCount(currentSummary.ticks.count)}
      </span>
    {/if}
  {/if}
  {#if error}
    <span class="text-xs text-destructive">{error}</span>
  {/if}
</div>
