<script lang="ts">
  import {
    atproto,
    previousHandles,
  } from "#lib/data/network/atproto.svelte.js";
  import { atprotoReturnPath } from "#lib/data/network/atproto-return.js";
  import { getBrowserUrl } from "#lib/helpers/url.js";
  import { fetchTypeaheadHandles } from "#lib/data/network/typeahead.js";
  import { Button } from "#components/ui/button/index.js";
  import { Input } from "#components/ui/input/index.js";
  import Loader from "#components/ui/loader.svelte";

  /**
   * The Atmosphere (ATProto) login form, shared by the account page and the tick popups
   * (issues #253 and #263). Renders nothing while a session is already active.
   */
  let { ticking = false }: { ticking?: boolean } = $props();
  let atHandle = $state("");
  let atConnecting = $state(false);
  let atError = $state<string>();

  const knownHandles = previousHandles();

  /**
   * Remote handle suggestions from the public typeahead index (issue #562), queried as the user
   * types. Empty while offline or when the service is unreachable: the local suggestions remain.
   */
  let typeaheadHandles = $state<string[]>([]);

  // Debounced typeahead query, aborted and restarted on every keystroke. The abort also
  // cancels in-flight requests so a slow stale response never overwrites a fresh one.
  $effect(() => {
    const typed = atHandle.trim().replace(/^@/, "").toLowerCase();
    if (typed.length < 3) {
      typeaheadHandles = [];
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const handles = await fetchTypeaheadHandles(typed, controller.signal);
      typeaheadHandles = handles.filter((handle) => handle.toLowerCase() !== typed);
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  });

  /**
   * Autocomplete suggestions for the ATProto handle input (issues #232 and #562): the handles
   * already used on this device, completed with the handles found by the typeahead service for
   * the typed prefix.
   */
  const atHandleSuggestions = $derived.by(() => {
    const typed = atHandle.trim().replace(/^@/, "").toLowerCase();
    if (!typed) return [];
    const suggestions = knownHandles.filter(
      (h) => h.toLowerCase().startsWith(typed) && h.toLowerCase() !== typed,
    );
    for (const handle of typeaheadHandles)
      if (!suggestions.some((h) => h.toLowerCase() === handle.toLowerCase()))
        suggestions.push(handle);
    return suggestions.slice(0, 8);
  });

  async function connectAtProto(event: SubmitEvent) {
    event.preventDefault();
    atError = undefined;
    atConnecting = true;
    try {
      // Redirects to the user's ATProto provider; the session is activated when
      // the OAuth server redirects back to this page
      const returnTo = atprotoReturnPath(
        getBrowserUrl().href,
        location.origin,
        ticking,
      );
      if (!returnTo)
        throw new Error("Could not determine where to return after login");
      await atproto.signIn(atHandle, returnTo);
      atHandle = "";
    } catch (error) {
      atError =
        error instanceof Error && error.message === "User navigated back"
          ? "Login cancelled"
          : error instanceof Error
            ? error.message
            : String(error);
    } finally {
      atConnecting = false;
    }
  }
</script>

{#if atproto.initializing}
  <Loader class="h-10 py-2" />
{:else if !atproto.session}
  <form class="flex flex-col gap-2" onsubmit={connectAtProto}>
    <Input
      bind:value={atHandle}
      placeholder="Handle (e.g. alice.bsky.social)"
      required
      list="atproto-handle-suggestions"
      autocomplete="username"
      autocapitalize="none"
      autocorrect="off"
      spellcheck="false"
    />
    <datalist id="atproto-handle-suggestions">
      {#each atHandleSuggestions as suggestion (suggestion)}
        <option value={suggestion}></option>
      {/each}
    </datalist>
    <Button
      type="submit"
      variant="outline"
      disabled={atConnecting || !atHandle.trim()}
    >
      {atConnecting ? "Redirecting..." : "Continue"}
    </Button>
    <p class="text-xs text-muted-foreground">
      You will be redirected to your Atmosphere provider to log in and authorize
      Bloknote.
    </p>
    {#if atError}
      <p class="text-xs text-destructive">{atError}</p>
    {/if}
  </form>
{/if}
