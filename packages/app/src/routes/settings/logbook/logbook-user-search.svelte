<script lang="ts">
  /**
   * The header of someone else's logbook view (issue #622): the input searches the public
   * typeahead index for Atmosphere handles, and selecting one opens their public logbook via the
   * `?did=` param. There is no public index of who logs climbs, so the actor search is the best
   * available approximation.
   */
  import { goto } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { Input } from "#components/ui/input/index.js";

  const TYPEAHEAD_URL = "https://typeahead.cove.town/xrpc/town.cove.actor.searchActorsTypeahead";

  let query = $state("");
  let suggestions = $state<string[]>([]);

  const typed = $derived(query.trim().replace(/^@/, "").toLowerCase());

  $effect(() => {
    if (typed.length < 3) {
      suggestions = [];
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`${TYPEAHEAD_URL}?q=${encodeURIComponent(typed)}&limit=5`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as { actors?: { handle?: string }[] };
        // The exact typed handle stays in the list too: pasting a full handle must offer it
        // (issue #645)
        const handles = (data.actors ?? []).map((actor) => actor.handle ?? "");
        suggestions = [...new Set([...handles, typed])].filter(Boolean);
      } catch {
        // Offline, aborted or service down: keep the suggestions already shown
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  });

  function open(handle: string) {
    void goto(`${resolve("/settings/logbook")}?did=${encodeURIComponent(handle)}`);
  }

  /** Enter opens the typed handle directly, without waiting for the typeahead (issue #645) */
  function openTyped(event: KeyboardEvent) {
    if (event.key !== "Enter" || !typed) return;
    event.preventDefault();
    open(typed);
  }
</script>

<section class="border-t py-6" aria-label="Whose logbook">
  <h2 class="font-medium">Your logbook</h2>
  <p class="mt-1 text-sm text-muted-foreground">
    Find someone else's public logbook — search their Atmosphere handle:
  </p>
  <div class="mt-2 flex max-w-md flex-col gap-1.5">
    <Input
      bind:value={query}
      placeholder="Handle (e.g. alice.bsky.social)"
      aria-label="Search a logbook by handle"
      autocapitalize="none"
      autocorrect="off"
      spellcheck="false"
      onkeydown={openTyped}
    />
    {#if suggestions.length > 0}
      <div class="flex flex-wrap gap-1.5">
        {#each suggestions as handle (handle)}
          <button
            type="button"
            class="rounded border px-2 py-0.5 text-xs hover:bg-muted"
            onclick={() => open(handle)}
          >
            {handle}
          </button>
        {/each}
      </div>
    {/if}
  </div>
</section>
