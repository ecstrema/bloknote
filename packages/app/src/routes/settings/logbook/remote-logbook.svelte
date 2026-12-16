<script lang="ts">
  /**
   * Read-only view of another climber's logbook (issue #516): the `?did=` param of the logbook
   * page points at an ATProto DID or handle. The public records are fetched without a session
   * through the public Bluesky XRPC, resolved against the local dataset, and listed read-only.
   */
  import { resolve } from "$app/paths";
  import { getGrade } from "@bloknote/osm-climbing";
  import type { TickRecord } from "@bloknote/common";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import { displayLogbookGrade } from "./logbook-grade.js";
  import { tickStyle } from "./logbook-filter.js";
  import Loader from "#components/ui/loader.svelte";
  import { Button } from "#components/ui/button/index.js";

  let { did }: { did: string } = $props();

  const PUBLIC_XRPC = "https://public.api.bsky.app";
  const TICK_COLLECTION = "org.bloknote.logbook.tick";

  type RemoteTick = TickRecord & { uri: string };

  let profile = $state<{ displayName?: string; handle?: string }>();
  let ticks = $state<RemoteTick[]>([]);
  let loading = $state(true);
  let failed = $state(false);

  const name = $derived(profile?.displayName || profile?.handle || did);

  $effect(() => {
    const repo = did;
    let cancelled = false;
    loading = true;
    failed = false;
    ticks = [];
    profile = undefined;
    void (async () => {
      try {
        // Display name and handle from the public Bluesky profile
        const profileRes = await fetch(`${PUBLIC_XRPC}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(repo)}`);
        if (!cancelled && profileRes.ok) {
          const data = (await profileRes.json()) as { displayName?: string; handle?: string };
          profile = { displayName: data.displayName, handle: data.handle };
        }
        // Public ticks, page by page until the repo is exhausted
        const collected: RemoteTick[] = [];
        let cursor: string | undefined;
        do {
          const url = new URL(`${PUBLIC_XRPC}/xrpc/com.atproto.repo.listRecords`);
          url.searchParams.set("repo", repo);
          url.searchParams.set("collection", TICK_COLLECTION);
          url.searchParams.set("limit", "100");
          if (cursor) url.searchParams.set("cursor", cursor);
          const res = await fetch(url);
          if (!res.ok) throw new Error(`Could not load the logbook (${res.status})`);
          const data = (await res.json()) as { records?: { uri: string; value: TickRecord }[]; cursor?: string };
          for (const record of data.records ?? []) collected.push({ ...record.value, uri: record.uri });
          cursor = data.cursor;
        } while (cursor && !cancelled);
        if (!cancelled) {
          ticks = collected.sort((a, b) => (b.climbedAt ?? "").localeCompare(a.climbedAt ?? ""));
          loading = false;
        }
      } catch (error) {
        console.error("Could not load the remote logbook", error);
        if (!cancelled) {
          failed = true;
          loading = false;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  });

  interface Resolved {
    slug?: string;
    name?: string;
    grade?: string;
  }
  /** Ticks resolved against the local dataset: the route's page, name and grade */
  let resolved = $state<Record<string, Resolved>>({});
  $effect(() => {
    const refs = [...new Set(ticks.filter((t) => t.subject).map((t) => `${t.subject!.type}-${t.subject!.id}`))];
    if (!localDb.ready || refs.length === 0) return;
    let cancelled = false;
    void localDb.getByOsmRefs(refs).then((entries) => {
      if (cancelled) return;
      resolved = Object.fromEntries(
        Object.entries(entries).map(([ref, entry]) => {
          const tags = "tags" in entry.data ? (entry.data.tags ?? {}) : {};
          const grade = getGrade(tags)?.v;
          return [
            ref,
            {
              slug: entry.slug,
              name: tags.name,
              grade: grade ? displayLogbookGrade(grade).v : undefined,
            } satisfies Resolved,
          ];
        }),
      );
    });
    return () => {
      cancelled = true;
    };
  });
</script>

<section class="flex flex-col gap-4 border-t py-6" aria-label="Remote logbook">
  <div class="flex flex-wrap items-center justify-between gap-2">
    <div>
      <h2 class="font-medium">{name}'s logbook</h2>
      <p class="mt-1 text-sm text-muted-foreground">Read-only view of another climber's public logs ({did}).</p>
    </div>
    <Button size="sm" variant="outline" href={resolve("/settings/logbook")}>View your logbook</Button>
  </div>

  {#if loading}
    <Loader class="h-24" />
  {:else if failed}
    <p class="rounded-md border border-destructive/40 p-3 text-sm text-destructive">
      Could not load this logbook. The account may not exist, or its repository is unavailable.
    </p>
  {:else if ticks.length === 0}
    <p class="text-sm text-muted-foreground">No public logs.</p>
  {:else}
    <ul class="flex flex-col gap-1">
      {#each ticks as tick (tick.uri)}
        {@const info = tick.subject ? resolved[`${tick.subject.type}-${tick.subject.id}`] : undefined}
        <li class="flex flex-wrap items-center gap-2 rounded border p-2 text-sm">
          {#if info?.slug}
            <a href={resolve("/world/[...slug]", { slug: info.slug })} class="font-medium underline underline-offset-2">
              {info.name ?? tick.name ?? "Unnamed"}
            </a>
          {:else}
            <span class="font-medium">{tick.name ?? "Unnamed"}</span>
          {/if}
          {#if info?.grade !== undefined}
            <span class="text-xs text-muted-foreground">{info.grade}</span>
          {:else if tick.grade !== undefined}
            <span class="text-xs text-muted-foreground">{tick.grade}</span>
          {/if}
          <span class="text-xs text-muted-foreground">{tickStyle(tick)}</span>
          {#if tick.comment}
            <span class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{tick.comment}</span>
          {/if}
          {#if tick.climbedAt}
            <span class="ms-auto text-xs tabular-nums text-muted-foreground">{tick.climbedAt.slice(0, 10)}</span>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>