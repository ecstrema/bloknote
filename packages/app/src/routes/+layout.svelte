<script lang="ts">
  import { browser } from "$app/env";
  import { navigating, page, updated } from "$app/state";
  import { resolve } from "$app/paths";
  import { localDb, DATA_STALE_AFTER_DAYS } from "#lib/data/db/local-db.svelte.js";
  import { dataClient } from "#lib/data/network/data-client.js";
  import { fetchLatestDataUpdate } from "#lib/data/network/data-update.js";
  import { pruneWeatherCache } from "#lib/data/network/weather.js";

  const downloading = $derived(localDb.status === "downloading");
  const downloadPercent = $derived(localDb.total ? Math.min(100, (localDb.loaded / localDb.total) * 100) : undefined);

  // The loading bar only makes sense while a connection can actually make progress (issue #549):
  // while offline the download and the navigations sit still, and the bar would spin forever
  let online = $state(browser ? navigator.onLine : true);
  $effect(() => {
    const update = () => (online = navigator.onLine);
    addEventListener("online", update);
    addEventListener("offline", update);
    return () => {
      removeEventListener("online", update);
      removeEventListener("offline", update);
    };
  });

  // Sveltekit checks for updates on navigation. We need this for idle pages.
  $effect(() => {
    const interval = setInterval(
      async () => {
        await updated.check();
      },
      15 * 60 * 1000,
    ); // 15 minutes

    return () => clearInterval(interval);
  });

  import "./layout.css";

  import { setMode, userPrefersMode } from "#lib/data/mode.svelte.js";
  import { onMount, untrack } from "svelte";
  import { i18n, initLocale, isLocale, setLocale } from "#lib/i18n.svelte.js";
  import { atproto } from "#lib/data/network/atproto.svelte.js";
  import { gradingScales } from "#lib/data/grading-scales.svelte.js";
  import EditNudge from "#lib/components/shell/edit-nudge.svelte";
  import LoginPromptDialog from "#lib/components/login-prompt-dialog.svelte";
  import ToastStack from "#lib/components/toast-stack.svelte";
  import { showToast } from "#lib/components/toasts.svelte.js";
  import AppProvider from "#components/shell/providers/app-provider.svelte";
  import AppShell from "#components/shell/app-shell.svelte";
  import OsmChanges from "#components/shell/osm-changes.svelte";
  import SharedChartTooltip from "#components/charts/shared-chart-tooltip.svelte";
  import type { LayoutLoadType } from "./+layout";
  const { children, data }: { children: import("svelte").Snippet; data: LayoutLoadType } = $props();

  const DATA_REFRESH_INTERVAL = 6 * 60 * 60 * 1000;
  /** Set right before reloading for an app update, consumed after the reload to confirm it (issue #370) */
  const APP_UPDATED_KEY = "bloknote:app-updated";
  /** The data update version the user dismissed, with the dismissal time (issue #658) */
  const DATA_UPDATE_DISMISSED_KEY = "bloknote:data-update-dismissed";
  /** How long a dismissed data update stays quiet, even across reloads (issue #658) */
  const DATA_UPDATE_DISMISS_DURATION = 24 * 60 * 60 * 1000;

  type DataUpdate = { version: string; date?: string; bytes?: number };

  /** Set when the published dataset differs from the one stored locally */
  let dataUpdate = $state<DataUpdate>();
  let dismissedVersion = $state<string>();

  /** Whether the user dismissed the app update banner */
  let dismissed = $state(false);

  /** Whether the user dismissed the ATProto permissions banner (issue #227) */
  let permissionsDismissed = $state(false);

  /** How old the locally stored dataset is, in a human-readable form */
  function dataAgeLabel(): string {
    const days = localDb.dataAgeDays;
    if (days === undefined) return "an unknown date";
    if (days <= 0) return "today";
    if (days === 1) return "yesterday";
    if (days <= DATA_STALE_AFTER_DAYS) return `${days} days ago`;
    return `${days} days ago (over a week old)`;
  }

  async function checkForDataUpdate(): Promise<void> {
    // The version is read from the static API the app itself can download: on the deployed site it
    // is the published dataset, while the dev server serves the one generated on this machine
    // (issue #414). Announcing it is safe in both cases: "Update" re-downloads from the same origin.
    if (localDb.status === "unknown" && localDb.hasMarker) await localDb.init();
    if (!localDb.ready || !localDb.persistent) return;

    const update = await fetchLatestDataUpdate();
    if (!update) return;
    if (update.version === localDb.dataVersion) return;
    // Already announced this version: reassigning would re-fire the announcement toast on
    // every check while the dataset is not updated (issue #383)
    if (dataUpdate?.version === update.version) return;
    // A version the user dismissed stays quiet for a day, across reloads (issue #658)
    if (recentlyDismissedDataUpdate(update.version)) return;
    dataUpdate = update;
  }

  /** Whether this data version was dismissed less than a day ago (issue #658) */
  function recentlyDismissedDataUpdate(version: string): boolean {
    try {
      const raw = localStorage.getItem(DATA_UPDATE_DISMISSED_KEY);
      if (!raw) return false;
      const dismissed = JSON.parse(raw) as { version?: string; at?: number };
      return dismissed.version === version && typeof dismissed.at === "number" && Date.now() - dismissed.at < DATA_UPDATE_DISMISS_DURATION;
    } catch {
      return false;
    }
  }

  function dismissDataUpdate(version: string | undefined): void {
    dismissedVersion = version;
    if (version === undefined) return;
    try {
      localStorage.setItem(DATA_UPDATE_DISMISSED_KEY, JSON.stringify({ version, at: Date.now() }));
    } catch {
      // Storage full or unavailable: the dismissal only lasts the session
    }
  }

  function updateData(): void {
    if (!dataUpdate) return;
    const { version, bytes } = dataUpdate;
    dataUpdate = undefined;
    void localDb.refresh(version, bytes);
  }

  // When a visited page turns out to have newer data on OSM, check whether a newer dataset is published.
  $effect(() => {
    if (localDb.upstreamChanged) untrack(() => void checkForDataUpdate());
  });

  onMount(() => {
    pruneWeatherCache();
    void initLocale();
    // A client without a local dataset must start building it on every page (issue #705): the
    // world page reads the static API directly, and its graphs used to pulse forever waiting for
    // a build that nothing had asked for. No-op when the dataset is already there or downloading.
    dataClient.ensureDatasetDownload();
    void checkForDataUpdate();
    const interval = setInterval(checkForDataUpdate, DATA_REFRESH_INTERVAL);
    // If the reload of a previous "Update" landed here, confirm the new version (issue #370)
    if (localStorage.getItem(APP_UPDATED_KEY)) {
      localStorage.removeItem(APP_UPDATED_KEY);
      showToast("You are now on the latest version of Bloknote.");
    }
    return () => clearInterval(interval);
  });

  // Apply the appearance, language and grading scales synced from the ATProto account when they
  // change on it (issues #187 and #238). Only the server reads are applied (issue #702): the
  // local echoes of saveSettings and stale in-flight reads never revert a local change, and the
  // pushes happen in the settings page when the user edits the settings themselves.
  $effect(() => {
    const remote = atproto.remoteSettings;
    if (!atproto.session || !remote) return;
    untrack(() => {
      if (remote.mode && remote.mode !== userPrefersMode.current) setMode(remote.mode);
      if (remote.locale && isLocale(remote.locale) && remote.locale !== i18n.locale) void setLocale(remote.locale);
      gradingScales.applyRemote(remote);
    });
  });
  // Announce available updates as toasts (bottom-right). Toasts with actions stay until dismissed,
  // and the dismissal states below prevent them from reappearing for the same version/session.
  $effect(() => {
    if (dataUpdate && dataUpdate.version !== dismissedVersion) {
      showToast("New climbing data is available", {
        detail: `Your offline data is from ${dataAgeLabel()}`,
        timeout: 0,
        actions: [
          { label: "Update", onclick: () => updateData() },
          { label: "Dismiss", variant: "outline", onclick: () => dismissDataUpdate(dataUpdate?.version) },
        ],
      });
    }
  });

  $effect(() => {
    if (updated.current && !dismissed) {
      showToast("A new version of Bloknote is available", {
        timeout: 0,
        actions: [
          {
            label: "Update",
            onclick: () => {
              localStorage.setItem(APP_UPDATED_KEY, "1");
              window.location.reload();
            },
          },
          { label: "Dismiss", variant: "outline", onclick: () => (dismissed = true) },
        ],
      });
    }
  });

  /**
   * Signs out and immediately restarts the OAuth flow with the known handle, opening the login
   * page of the PDS directly instead of routing through the accounts page (issue #492). Falls
   * back to the accounts page when the sign-in cannot start (e.g. offline).
   */
  function reconnectAtproto() {
    const handle = atproto.session?.handle;
    void atproto
      .disconnect()
      .then(() => (handle ? atproto.signIn(handle) : Promise.reject(new Error("No Atmosphere handle"))))
      .catch(() => {
        if (handle) window.location.href = resolve("/settings");
      });
  }

  $effect(() => {
    if (atproto.session && atproto.needsNewPermissions && !permissionsDismissed) {
      showToast("Reconnect your profile", {
        detail:
          "New features need permissions that your current connection is missing. Disconnect and reconnect your account to grant them.",
        timeout: 0,
        actions: [
          { label: "Reconnect", onclick: reconnectAtproto },
          { label: "Dismiss", variant: "outline", onclick: () => (permissionsDismissed = true) },
        ],
      });
    }
  });
  $effect(() => {
    if (atproto.sessionExpired) {
      showToast("Your profile session has expired", {
        detail: "Your logs are still visible below, but syncing them needs you to reconnect your account.",
        timeout: 0,
        actions: [
          { label: "Reconnect", onclick: reconnectAtproto },
          { label: "Dismiss", variant: "outline", onclick: () => (atproto.sessionExpired = false) },
        ],
      });
    }
  });
// The shell lives in the root layout (issue #497): the home page breaks out of it, and the api,
// print, commons-oauth and edit-map routes opt out of it entirely
const routeId = $derived(page.route?.id ?? "");
const shell = $derived(
  routeId !== "/" && !["/api", "/print", "/commons-oauth", "/edit-map"].some((route) => routeId.startsWith(route)),
);
</script>

{#if online}
  {#if downloading && downloadPercent !== undefined}
    <div
      class="fixed top-0 inset-x-0 h-0.5 z-50 bg-primary/20"
      role="progressbar"
      aria-label={localDb.phase === "parsing" ? "Parsing data" : "Downloading data"}
    >
      <div class="h-full bg-primary transition-[width]" style:width="{downloadPercent}%"></div>
    </div>
  {:else if downloading || navigating.to}
    <div class="fixed top-0 inset-x-0 h-0.5 z-50 overflow-hidden bg-primary/20" role="progressbar" aria-label="Loading">
      <div class="loader-bar h-full w-1/3 bg-primary"></div>
    </div>
  {/if}
{/if}

{#if shell}
  <AppProvider slug={data.slug} currentItem={data.currentItem} additionalDataJSON={data.additionalData}>
    <AppShell>
      {@render children()}
      <!-- The pending-edits "Save" button shows on every page with the shell (issue #787): the
           style and grade edits of the logbook are pending OSM changes too, and pushing them
           used to require navigating back to a world page first -->
      <OsmChanges />
    </AppShell>
  </AppProvider>
{:else}
  {@render children()}
{/if}

<EditNudge />

<LoginPromptDialog />

<ToastStack />

<SharedChartTooltip />

<style>
  .loader-bar {
    animation: loader-slide 1.1s ease-in-out infinite;
  }
  @keyframes loader-slide {
    from {
      transform: translateX(-100%);
    }
    to {
      transform: translateX(300%);
    }
  }
</style>
