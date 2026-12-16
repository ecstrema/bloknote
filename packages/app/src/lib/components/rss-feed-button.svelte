<script module lang="ts">
  /** Availability probe results per feed URL, shared by every page of the session (issue #390) */
  const availability = new Map<string, Promise<boolean>>();

  function feedAvailability(url: string): Promise<boolean> {
    let probe = availability.get(url);
    if (!probe) {
      probe = fetch(url, { method: "HEAD" })
        .then((res) => res.ok)
        .catch(() => false);
      availability.set(url, probe);
    }
    return probe;
  }
</script>

<script lang="ts">
  import { browser } from "$app/env";
  import { Button } from "#components/ui/button/index.js";
  import * as Popover from "#components/ui/popover/index.js";
  import { resolve } from "$app/paths";
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import { cn } from "#lib/utils.js";

  let { slug, class: className }: { slug: string; class?: string } = $props();

  // The feed is served next to the page itself (issue #380), not under /api/
  const pagePath = $derived(
    resolve("/world/[...slug]", { slug }).replace(/\/$/, ""),
  );
  const feedUrl = $derived(`${pagePath}/feed.xml`);
  // Subscription records on the PDS hold absolute URLs: the feed, and the page it belongs to
  const absolutePageUrl = $derived(
    browser ? `${location.origin}${pagePath}` : pagePath,
  );
  const absoluteFeedUrl = $derived(
    browser ? `${location.origin}${feedUrl}` : feedUrl,
  );

  // The feed only exists for areas with recent edits: probe it before showing the button. The
  // probes are memoized per feed, so navigating between the pages does not refetch them (issue #390)
  let available = $state<boolean>();
  $effect(() => {
    const url = feedUrl;
    available = undefined;
    let cancelled = false;
    feedAvailability(url).then((ok) => {
      if (!cancelled) available = ok;
    });
    return () => (cancelled = true);
  });

  // With a connected ATProto account, subscribing stores a community.lexicon.rss.subscription
  // record in the user's PDS instead of just opening the feed (issues #380, #390, #593)
  let subscribed = $state<boolean>();
  let busy = $state(false);
  let open = $state(false);
  $effect(() => {
    if (!available || !atproto.configured) return;
    let cancelled = false;
    atproto
      .listFeedSubscriptions()
      .then((entries) => {
        if (!cancelled)
          subscribed = entries.some(
            (entry) =>
              entry.url === absoluteFeedUrl || entry.url === absolutePageUrl,
          );
      })
      .catch(() => {
        if (!cancelled) subscribed = undefined;
      });
    return () => (cancelled = true);
  });

  async function toggleSubscription() {
    if (busy || !atproto.configured) return;
    busy = true;
    try {
      subscribed = await atproto.toggleFeedSubscription(
        absoluteFeedUrl,
        absolutePageUrl,
      );
    } catch (error) {
      console.error("Could not update the feed subscription", error);
    } finally {
      busy = false;
    }
  }

  let copied = $state(false);
  async function copyFeedUrl() {
    await navigator.clipboard.writeText(feedUrl);
    copied = true;
    setTimeout(() => (copied = false), 1500);
  }
</script>

<svelte:head>
  {#if available}
    <link
      rel="alternate"
      type="application/rss+xml"
      title="Recent climbing changes"
      href={feedUrl}
    />
  {/if}
</svelte:head>

{#if available}
  {#if atproto.configured}
    <Popover.Root bind:open>
      <Popover.Trigger>
        {#snippet child({ props })}
          <Button
            {...props}
            class={cn(className)}
            variant={subscribed ? "default" : "outline"}
            size="icon-sm"
            aria-pressed={subscribed}
            disabled={busy}
            title={subscribed
              ? "You are subscribed: open to unsubscribe or get the feed"
              : "Subscribe to the RSS feed of recently added or edited climbs"}
            aria-label={subscribed
              ? "Manage your feed subscription"
              : "Subscribe to the RSS feed of recently added or edited climbs"}
          >
            <span class="icon-[lucide--rss] shrink-0 size-4"></span>
          </Button>
        {/snippet}
      </Popover.Trigger>

      <Popover.Content class="w-72" side="bottom" align="end">
        <div class="flex flex-col gap-2.5">
          <p class="text-sm font-semibold">RSS feed</p>
          {#if subscribed === undefined}
            <p class="text-xs text-muted-foreground">
              Checking your subscription...
            </p>
          {:else if subscribed}
            <p class="text-xs text-muted-foreground">
              You are subscribed: recent climbs and edits of this region appear
              in your feed reader, like <a
                href="https://skyreader.app"
                target="_blank"
                rel="noopener noreferrer"
                class="text-primary hover:underline"
              >
                Sky Reader
              </a>
              or
              <a
                href="https://webnerd.ai/"
                target="_blank"
                rel="noopener noreferrer"
                class="text-primary hover:underline"
              >
                Webnerd Reader
              </a>.
            </p>
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onclick={toggleSubscription}
            >
              Unsubscribe
            </Button>
          {:else}
            <p class="text-xs text-muted-foreground">
              Save the subscription to your Atmosphere repository, or get the
              feed directly.
            </p>
            <Button size="xs" disabled={busy} onclick={toggleSubscription}>
              Subscribe on Atmosphere
            </Button>
          {/if}
          <div class="flex items-center justify-between gap-2 border-t pt-2">
            <a
              href={feedUrl}
              target="_blank"
              rel="noopener noreferrer"
              class="text-xs text-primary hover:underline"
            >
              Open the feed
            </a>
            <Button size="xs" variant="outline" onclick={copyFeedUrl}>
              <span
                aria-hidden="true"
                class="icon-[lucide--copy] shrink-0 size-3.5"
              ></span>
              {copied ? "Copied" : "Copy URL"}
            </Button>
          </div>
        </div>
      </Popover.Content>
    </Popover.Root>
  {:else}
    <Button
      class={cn(className)}
      variant="outline"
      size="icon-sm"
      href={feedUrl}
      target="_blank"
      rel="noopener noreferrer"
      title="Subscribe to the RSS feed of recently added or edited climbs"
      aria-label="Subscribe to the RSS feed of recently added or edited climbs"
    >
      <span class="icon-[lucide--rss] shrink-0 size-4"></span>
    </Button>
  {/if}
{/if}
