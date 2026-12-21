<script lang="ts">
  import { onMount } from "svelte";
  import { Button } from "#components/ui/button/index.js";
  import * as Dialog from "#components/ui/dialog/index.js";
  import { sharedOsmUser } from "#lib/data/app-state.js";
  import { loginPrompt } from "#lib/data/login-prompt.svelte.js";
  import AtprotoLogin from "#components/atproto-login.svelte";
  import { getBrowserUrl } from "#lib/helpers/url.js";

  // Logging in closes the dialog: the OSM session arrives from its login popup, the ATProto
  // session activates after the provider redirects back to this page
  $effect(() => {
    if (sharedOsmUser.loggedIn) loginPrompt.close();
  });

  // A redirect can open the dialog directly with ?login=osm or ?login=atproto (issue #435)
  onMount(() => {
    const url = getBrowserUrl();
    const requested = url.searchParams.get("login");
    if (requested !== "osm" && requested !== "atproto") return;
    if (!url.searchParams.has("login")) return;
    loginPrompt.open(requested);
    url.searchParams.delete("login");
    history.replaceState(history.state, "", url);
  });
</script>

<Dialog.Root
  open={loginPrompt.openState}
  onOpenChange={(open) => {
    if (!open) loginPrompt.close();
  }}
>
  <Dialog.Content id="login-prompt" class="max-w-sm">
    <Dialog.Header>
      <Dialog.Title>Log in</Dialog.Title>
      <Dialog.Description>
        {loginPrompt.provider === "atproto"
          ? "Your climbs, ratings and bookmarks live on your own Atmosphere identity: the data moves with you across apps."
          : "Edits are saved to OpenStreetMap, a free shared database that works across tons of apps and websites. Improve the climbing data once and every climber benefits."}
      </Dialog.Description>
    </Dialog.Header>

    {#if loginPrompt.provider === "atproto"}
      <div class="flex flex-col gap-3">
        <AtprotoLogin />
        <!-- Signup link below the login (issue #433) -->
        <p class="text-xs text-muted-foreground">
          No account yet?
          <a
            class="underline underline-offset-2 hover:text-foreground"
            href="https://eurosky.social/"
            target="_blank"
            rel="noreferrer"
          >
            Create one on Eurosky
          </a>
          or use any other Atmosphere provider.
        </p>
      </div>
    {:else if sharedOsmUser.loggedIn}
      <p class="text-sm text-muted-foreground">
        You are already logged in with OpenStreetMap.
      </p>
    {:else}
      <div class="flex flex-col gap-3">
        <Button
          onclick={() => {
            loginPrompt.close();
            sharedOsmUser.login();
          }}
        >
          <span aria-hidden="true" class="icon-[lucide--log-in] shrink-0 size-4"
          ></span>
          Log in with OpenStreetMap
        </Button>
        <!-- Signup link below the login (issue #433) -->
        <p class="text-xs text-muted-foreground">
          No account yet?
          <a
            class="underline underline-offset-2 hover:text-foreground"
            href="https://www.openstreetmap.org/user/new"
            target="_blank"
            rel="noreferrer"
          >
            Create one on openstreetmap.org
          </a>.
        </p>
      </div>
    {/if}
  </Dialog.Content>
</Dialog.Root>
