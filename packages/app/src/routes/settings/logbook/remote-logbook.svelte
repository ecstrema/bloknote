<script lang="ts">
  /**
   * Read-only view of another climber's logbook (issue #516): the `?did=` param of the logbook
   * page points at an ATProto DID or handle. The public records are fetched without a session
   * through the public Bluesky XRPC, resolved against the local dataset, and shown with the same
   * stats panel as the local logbook (issue #759), plus the read-only list below.
   */
  import { resolve } from "$app/paths";
  import { getGrade } from "@bloknote/osm-climbing";
  import { localDb } from "#lib/data/db/local-db.svelte.js";
  import { displayLogbookGrade } from "./logbook-grade.js";
  import { tickStyle } from "./logbook-filter.js";
  import type { LogbookFilter } from "./logbook-filter.js";
  import type { LocalTickEntry } from "#lib/data/network/atproto.svelte.js";
  import UserStatsPanel from "./user-stats-panel.svelte";
  import Loader from "#components/ui/loader.svelte";

  let {
    did,
    filter,
    onfilter,
    onlength,
  }: {
    did: string;
    filter?: LogbookFilter;
    onfilter: (filter: LogbookFilter) => void;
    onlength: () => void;
  } = $props();

  const PUBLIC_XRPC = "https://public.api.bsky.app";
  const PLC_DIRECTORY = "https://plc.directory";
  const TICK_COLLECTION = "org.bloknote.logbook.tick";

  let profile = $state<{ displayName?: string; handle?: string }>();
  let ticks = $state<LocalTickEntry[]>([]);
  let loading = $state(true);
  let failed = $state(false);

  const name = $derived(profile?.displayName || profile?.handle || did);

  /** Resolves a handle to its DID, passing DIDs through (issue #645) */
  async function resolveDid(actor: string): Promise<string> {
    if (actor.startsWith("did:")) return actor;
    const res = await fetch(`${PUBLIC_XRPC}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(actor)}`);
    if (!res.ok) throw new Error(`Could not resolve the handle (${res.status})`);
    const data = (await res.json()) as { did?: string };
    if (!data.did) throw new Error("The handle did not resolve to a DID");
    return data.did;
  }

  /**
   * Resolves the DID to its data (PDS) server, where the records actually live (issue #645):
   * `com.atproto.repo.listRecords` is only implemented on the PDS — the public Bluesky AppView
   * answers 501 for it. DIDs resolve through the PLC directory (did:plc) or the well-known
   * document (did:web).
   */
  async function resolvePds(did: string): Promise<string> {
    let doc: { service?: { id: string; serviceEndpoint?: string }[] };
    if (did.startsWith("did:plc:")) {
      const res = await fetch(`${PLC_DIRECTORY}/${encodeURIComponent(did)}`);
      if (!res.ok) throw new Error(`Could not resolve the DID (${res.status})`);
      doc = (await res.json()) as typeof doc;
    } else if (did.startsWith("did:web:")) {
      const host = decodeURIComponent(did.slice("did:web:".length)).split(":")[0];
      const res = await fetch(`https://${host}/.well-known/did.json`);
      if (!res.ok) throw new Error(`Could not resolve the DID (${res.status})`);
      doc = (await res.json()) as typeof doc;
    } else {
      throw new Error(`Unsupported DID method: ${did}`);
    }
    const pds = doc.service?.find((s) => s.id.endsWith("#atproto_pds"))?.serviceEndpoint;
    if (!pds) throw new Error("The account does not publish a data server");
    return pds;
  }

  $effect(() => {
    const repo = did;
    let cancelled = false;
    loading = true;
    failed = false;
    ticks = [];
    profile = undefined;
    void (async () => {
      try {
        // Display name and handle from the public Bluesky profile (best effort)
        const profileRes = await fetch(`${PUBLIC_XRPC}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(repo)}`);
        if (!cancelled && profileRes.ok) {
          const data = (await profileRes.json()) as { displayName?: string; handle?: string };
          profile = { displayName: data.displayName, handle: data.handle };
        }
        // The actual repo lives on the account's PDS, not on the Bluesky AppView (issue #645)
        const resolvedDid = await resolveDid(repo);
        const pds = await resolvePds(resolvedDid);
        // Public ticks, page by page until the repo is exhausted
        const collected: LocalTickEntry[] = [];
        let cursor: string | undefined;
        do {
          const url = new URL(`${pds}/xrpc/com.atproto.repo.listRecords`);
          url.searchParams.set("repo", resolvedDid);
          url.searchParams.set("collection", TICK_COLLECTION);
          url.searchParams.set("limit", "100");
          if (cursor) url.searchParams.set("cursor", cursor);
          const res = await fetch(url);
          if (!res.ok) throw new Error(`Could not load the logbook (${res.status})`);
          const data = (await res.json()) as { records?: { uri: string; value: LocalTickEntry }[]; cursor?: string };
          for (const record of data.records ?? []) {
            // The deterministic local id keys the charts' each blocks (the uri is stable)
            collected.push({ ...record.value, uri: record.uri, localId: record.uri });
          }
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
  <div>
    <a
      href={resolve("/settings/logbook")}
      class="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
    >
      <span class="icon-[lucide--arrow-left] size-4"></span>
      Back to your logbook
    </a>
    <h2 class="mt-1 font-medium">{name}'s logbook</h2>
    <p class="mt-1 text-sm text-muted-foreground">Read-only view of another climber's public logs ({did}).</p>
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
    <!-- The same charts and stats as the local logbook, fed with the remote logs (issue #759) -->
    <UserStatsPanel data={{ ticks, stars: [], ratings: [], comments: [] }} {filter} onfilter={onfilter} onlength={onlength} />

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