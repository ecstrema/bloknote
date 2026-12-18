<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { getUser, isLoggedIn } from "osm-api";
  import { Button } from "#components/ui/button/index.js";
  import { loginOsm, logoutOsm } from "#lib/data/network/osm.svelte.js";
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import { fetchBloknoteAuthors } from "#lib/data/network/aggregator.js";
  import { authorName } from "#lib/data/network/author-names.svelte.js";
  import { locales, type Locale } from "#lib/i18n.svelte.js";
  import AtprotoLogin from "#lib/components/atproto-login.svelte";
  import {
    getCommonsAccessToken,
    getCommonsUsername,
    logoutCommons,
    startCommonsLogin,
  } from "#lib/data/network/commons.js";

  let osmLoggedIn = $state<boolean | undefined>(undefined);
  let commonsLoggedIn = $state<boolean | undefined>(undefined);
  let commonsUsername = $state<string>();
  let commonsError = $state<string>();
  let atError = $state<string>();
  /** Avatar of the OSM account, used when the Bluesky profile has none (issue #273) */
  let osmAvatar = $state<string>();
  /** Display name of the OSM account, for the "connected as" links (issue #453) */
  let osmUsername = $state<string>();
  let avatarError = $state<string>();
  let copyingAvatar = $state(false);

  const osmUserUrl = $derived(
    osmUsername
      ? `https://www.openstreetmap.org/user/${encodeURIComponent(osmUsername)}`
      : undefined,
  );
  const osmChangesetsUrl = $derived(
    osmUserUrl ? `${osmUserUrl}/history` : undefined,
  );
  const commonsUserUrl = $derived(
    commonsUsername
      ? `https://commons.wikimedia.org/wiki/Special:Redirect/user/${encodeURIComponent(commonsUsername)}`
      : undefined,
  );

  /** Bluesky preferred languages the app does not offer yet (issue #284) */
  const missingBskyLanguages = $derived(
    atproto.bskyLanguages
      .map((code) => code.split("-")[0]!)
      .filter((code) => !locales.includes(code as Locale))
      .filter((code, index, all) => all.indexOf(code) === index),
  );

  const languageNames = new Intl.DisplayNames(["en"], { type: "language" });
  const missingLanguageNames = $derived(
    missingBskyLanguages.map((code) => {
      try {
        return languageNames.of(code) ?? code;
      } catch {
        return code;
      }
    }),
  );

  /** DIDs of the user's Bluesky follows that already use Bloknote (issue #596). Undefined while
   * loading or when a fetch failed: the section stays hidden, like every degraded network feature. */
  let followsOnBloknote = $state<string[] | undefined>();
  /** The session the follows were loaded for, so a reconnect reloads them */
  let followsLoadedForDid = $state<string>();

  $effect(() => {
    const did = atproto.session?.did;
    if (!did) return;
    untrack(() => {
      if (followsLoadedForDid === did) return;
      followsLoadedForDid = did;
      followsOnBloknote = undefined;
      void loadFollowsOnBloknote(did);
    });
  });

  async function loadFollowsOnBloknote(did: string) {
    const follows = await atproto.fetchFollowDids();
    if (!follows || atproto.session?.did !== did) return;
    const authors = await fetchBloknoteAuthors(follows);
    if (!authors || atproto.session?.did !== did) return;
    followsOnBloknote = authors;
  }

  onMount(() => {
    osmLoggedIn = isLoggedIn();
    if (osmLoggedIn) {
      getUser("me")
        .then((user) => {
          osmAvatar = user.img?.href;
          osmUsername = user.display_name;
        })
        .catch(() => {});
    }

    const accessToken = getCommonsAccessToken();
    if (!accessToken) {
      commonsLoggedIn = false;
      return;
    }

    commonsLoggedIn = true;
    void getCommonsUsername(accessToken)
      .then((username) => {
        commonsUsername = username;
      })
      .catch(() => {
        logoutCommons();
        commonsLoggedIn = false;
        commonsUsername = undefined;
      });
  });

  function toggleOsmLogin() {
    if (osmLoggedIn) {
      logoutOsm();
      osmLoggedIn = isLoggedIn();
      osmAvatar = undefined;
      osmUsername = undefined;
    } else {
      loginOsm(() => {
        osmLoggedIn = isLoggedIn();
        if (osmLoggedIn) {
          getUser("me")
            .then((user) => {
              osmAvatar = user.img?.href;
              osmUsername = user.display_name;
            })
            .catch(() => {});
        }
      });
    }
  }

  async function toggleCommonsLogin() {
    commonsError = undefined;
    if (commonsLoggedIn) {
      logoutCommons();
      commonsLoggedIn = false;
      commonsUsername = undefined;
      return;
    }

    try {
      await startCommonsLogin();
    } catch (error) {
      commonsError = error instanceof Error ? error.message : String(error);
    }
  }

  async function disconnectAtProto() {
    atError = undefined;
    try {
      await atproto.disconnect();
    } catch (error) {
      atError = error instanceof Error ? error.message : String(error);
    }
  }

  /** Uploads the OSM avatar as a blob and sets it on the Bluesky profile (issue #284) */
  async function copyOsmAvatar() {
    if (!osmAvatar) return;
    avatarError = undefined;
    copyingAvatar = true;
    try {
      await atproto.copyAvatar(osmAvatar);
    } catch (error) {
      avatarError = error instanceof Error ? error.message : String(error);
    } finally {
      copyingAvatar = false;
    }
  }

  const translationRequestUrl = $derived(
    `https://github.com/ecstrema/bloknote/issues/new?title=${encodeURIComponent(
      `Translation request: ${missingLanguageNames.join(", ")}`,
    )}`,
  );
</script>

<section
  class="grid gap-4 border-t py-6 sm:grid-cols-[minmax(0,1fr)_minmax(16rem,20rem)] sm:items-start"
>
  <div>
    <h2 class="font-medium">OpenStreetMap</h2>
    <p class="mt-1 text-sm text-muted-foreground">
      Stores the shared climbing directory—routes, sectors, crags, gyms, grades,
      and tags. Sign in to add, edit, reorganize, or fix climbing data and
      publish your changesets.
    </p>
    {#if osmUserUrl}
      <p class="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
        {#if osmAvatar}
          <img
            src={osmAvatar}
            alt=""
            class="size-5 rounded-full object-cover"
            referrerpolicy="no-referrer"
          />
        {/if}
        <span>
          Connected as <span class="font-medium text-foreground">
            {osmUsername}
          </span>
          ·
          <a
            class="text-primary hover:underline"
            href={osmUserUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Profile
          </a>
          ·
          <a
            class="text-primary hover:underline"
            href={osmChangesetsUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Changesets
          </a>
        </span>
      </p>
    {/if}
  </div>
  <Button
    onclick={toggleOsmLogin}
    disabled={osmLoggedIn === undefined}
    variant="outline"
  >
    {#if osmLoggedIn === undefined}
      Checking login status...
    {:else if osmLoggedIn}
      Log out of OpenStreetMap
    {:else}
      Log in with OpenStreetMap
    {/if}
  </Button>
</section>

<section
  class="grid gap-4 border-t py-6 sm:grid-cols-[minmax(0,1fr)_minmax(16rem,20rem)] sm:items-start"
>
  <div>
    <h2 class="font-medium">Atmosphere</h2>
    <p class="mt-1 text-sm text-muted-foreground">
      Stores your personal climbing activity on Atmosphere—logbook entries and
      ascents, comments, star ratings, and bookmarked climbs—in your own data
      repository, separate from OpenStreetMap.
    </p>
    {#if atproto.session}
      {@const avatar = atproto.avatar ?? osmAvatar}
      <p class="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
        {#if avatar}
          <img
            src={avatar}
            alt=""
            class="size-5 rounded-full object-cover"
            referrerpolicy="no-referrer"
          />
        {/if}
        <span>
          Connected as <span class="font-medium text-foreground">
            {atproto.session.handle ?? atproto.session.did}
          </span>
          · records are stored in your Atmosphere repository (PDS) ·
          <a
            class="text-primary hover:underline"
            href={`https://pds.ls/at://${atproto.session.did}`}
            target="_blank"
            rel="noopener noreferrer"
          >
            browse your data on pds.ls
          </a>
        </span>
      </p>
      {#if !atproto.avatar && osmAvatar}
        <p class="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          <Button
            variant="outline"
            size="sm"
            onclick={copyOsmAvatar}
            disabled={copyingAvatar}
          >
            {copyingAvatar
              ? "Copying your avatar..."
              : "Copy your OSM avatar to Bluesky"}
          </Button>
        </p>
      {/if}
      {#if avatarError}
        <p class="mt-2 text-xs text-destructive">{avatarError}</p>
      {/if}
      {#if missingLanguageNames.length > 0}
        <p class="mt-2 text-xs text-muted-foreground">
          Your Bluesky profile prefers {missingLanguageNames.join(", ")}, which
          Bloknote does not offer yet.
          <a
            class="text-primary hover:underline"
            href={translationRequestUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Request this translation
          </a>
        </p>
      {/if}
      {#if followsOnBloknote !== undefined}
        <div class="mt-3 text-sm">
          {#if followsOnBloknote.length > 0}
            <p class="text-muted-foreground">
              {followsOnBloknote.length}
              of your Bluesky follows already use Bloknote:
            </p>
            <ul class="mt-1 flex flex-wrap gap-x-2 gap-y-0.5">
              {#each followsOnBloknote as did (did)}
                <li>
                  <a
                    class="text-primary hover:underline"
                    href={`https://bsky.app/profile/${did}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {authorName(did)}
                  </a>
                </li>
              {/each}
            </ul>
          {:else}
            <p class="text-muted-foreground">None of your Bluesky follows use Bloknote yet.</p>
          {/if}
        </div>
      {/if}
    {/if}
    {#if atError}
      <p class="mt-2 text-xs text-destructive">{atError}</p>
    {/if}
  </div>
  {#if atproto.session}
    <Button variant="outline" onclick={disconnectAtProto}>
      Disconnect Atmosphere
    </Button>
  {:else}
    <AtprotoLogin />
  {/if}
</section>

<section
  class="grid gap-4 border-y py-6 sm:grid-cols-[minmax(0,1fr)_minmax(16rem,20rem)] sm:items-center"
>
  <div>
    <h2 class="font-medium">Wikimedia Commons</h2>
    <p class="mt-1 text-sm text-muted-foreground">
      Hosts freely licensed topo photos and crag images linked from
      OpenStreetMap climbing features. Sign in to upload new photos and attach
      them as topos.
    </p>
    {#if commonsLoggedIn && commonsUsername}
      <p class="mt-2 text-xs text-muted-foreground">
        Connected as <span class="font-medium text-foreground">
          {commonsUsername}
        </span>
        ·
        <a
          class="text-primary hover:underline"
          href={commonsUserUrl}
          target="_blank"
          rel="noopener noreferrer"
        >
          your page
        </a>
      </p>
    {/if}
    {#if commonsError}
      <p class="mt-2 text-xs text-destructive">{commonsError}</p>
    {/if}
  </div>
  <Button
    onclick={toggleCommonsLogin}
    disabled={commonsLoggedIn === undefined}
    variant="outline"
  >
    {#if commonsLoggedIn === undefined}
      Checking login status...
    {:else if commonsLoggedIn}
      Log out of Wikimedia
    {:else}
      Log in with Wikimedia
    {/if}
  </Button>
</section>
