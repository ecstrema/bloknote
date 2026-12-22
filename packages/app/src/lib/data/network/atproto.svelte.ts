import { browser } from "$app/env";
import { resolve } from "$app/paths";
import { MAX_RATING } from "@bloknote/common";
import type {
  CommentRecord,
  ListRecord,
  OsmElementRef,
  OpinionRecord,
  RatingRecord,
  RssSubscriptionRecord,
  SettingsRecord,
  SiteStandardSubscriptionRecord,
  StarRecord,
  TickAscent,
  TickRecord,
} from "@bloknote/common";
import {
  BrowserOAuthClient,
  TokenInvalidError,
  TokenRefreshError,
  TokenRevokedError,
  type OAuthSession,
} from "@atproto/oauth-client-browser";
import type { OsmFeature } from "osm-api";
import { getGrade } from "@bloknote/osm-climbing";
import { hasScaleFields } from "../grading-scale-record.js";
import { atprotoReturnPath } from "./atproto-return.js";

const SESSION_STORAGE_KEY = "bloknote:atproto-session";
const RETURN_STORAGE_KEY = "bloknote:atproto-return";
const HANDLES_STORAGE_KEY = "bloknote:atproto-handles";
const TICKS_STORAGE_KEY = "bloknote:atproto-ticks";
const STARS_STORAGE_KEY = "bloknote:atproto-stars";
const LISTS_STORAGE_KEY = "bloknote:atproto-lists";
const COMMENTS_STORAGE_KEY = "bloknote:atproto-comments";
const RATINGS_STORAGE_KEY = "bloknote:atproto-ratings";
const OPINIONS_STORAGE_KEY = "bloknote:atproto-opinions";
/** URIs of ticks edited while offline, replayed to the PDS on the next sync (issue #282) */
const TICK_EDITS_STORAGE_KEY = "bloknote:atproto-tick-edits";
/** URIs of ticks deleted while offline, deleted from the PDS on the next sync (issue #282) */
const TICK_DELETES_STORAGE_KEY = "bloknote:atproto-tick-deletes";
/** URIs of bookmark lists deleted while offline, deleted from the PDS on the next sync (issue #783) */
const LIST_DELETES_STORAGE_KEY = "bloknote:atproto-list-deletes";

const TICK_COLLECTION = "org.bloknote.logbook.tick";
const STAR_COLLECTION = "org.bloknote.osm.bookmark";
/** Named, self-contained bookmark lists ("Summer vacation 2027", issue #382) */
const LIST_COLLECTION = "org.bloknote.osm.list";
const COMMENT_COLLECTION = "org.bloknote.osm.comment";
const RATING_COLLECTION = "org.bloknote.osm.rating";
/** Suggested values for OSM fields (e.g. grade opinions), synced to the PDS (issue #512) */
const OPINION_COLLECTION = "org.bloknote.osm.opinion";
/** RSS feed subscriptions, synced to the PDS so any atproto reader can follow region changes (issues #380, #593) */
const RSS_SUBSCRIPTION_COLLECTION = "community.lexicon.rss.subscription";
/** site.standard publication subscriptions, which other readers may have written instead (issue #593) */
const SITE_STANDARD_SUBSCRIPTION_COLLECTION = "site.standard.graph.subscription";
/**
 * The private space holding the ticks and ratings of accounts that opted out of public logging
 * (issue #313): the space authority is the account itself, with a single fixed space key.
 */
const PRIVATE_LOGBOOK_SPACE_TYPE = "org.bloknote.private.logbook";
/**
 * The private space holding the bookmark lists (issue #644): new lists are private by default
 * and only become public (a repository record) when explicitly shared.
 */
const PRIVATE_LISTS_SPACE_TYPE = "org.bloknote.private.lists";
/** Both private spaces use the account itself as authority with a single fixed space key */
const PRIVATE_SPACE_SKEY = "self";
const SETTINGS_COLLECTION = "org.bloknote.actor.settings";
/** All synced preferences live in a single fixed-rkey record per account (issue #187) */
const SETTINGS_RKEY = "self";
/** The Bluesky profile record holding the avatar (issue #284) */
const PROFILE_COLLECTION = "app.bsky.actor.profile";
const PROFILE_RKEY = "self";
/** The Bluesky AppView service DID, used to proxy app.bsky.* calls (issue #284) */
const BSKY_APPVIEW = "did:web:api.bsky.app";

/**
 * The `client_id` of the deployed app: it points to the client metadata hosted
 * at static/client-metadata.json, which the OAuth server fetches to validate
 * the client. It must stay in sync with that file.
 */
const PRODUCTION_CLIENT_ID = "https://bloknote.org/client-metadata.json";
/**
 * Minimal granular permissions: only create/delete records in the app's own
 * collections on the user's PDS (ticks, bookmarks, comments, ratings, synced
 * settings), plus the private spaces (the private logbook of accounts that opted
 * out of public logging, issue #313, and the private lists, issue #644), the
 * Bluesky profile write and
 * preferences read needed to copy an avatar and honor the account's language
 * preferences (issue #284). Record listing (com.atproto.repo.listRecords) is a
 * public endpoint, so no read permission is needed. Must stay in sync with
 * static/client-metadata.json.
 */
const OAUTH_SCOPE =
  "atproto repo:org.bloknote.logbook.tick?action=create&action=update&action=delete repo:org.bloknote.osm.bookmark?action=create&action=delete repo:org.bloknote.osm.list?action=create&action=update&action=delete repo:org.bloknote.osm.comment?action=create&action=delete repo:org.bloknote.osm.rating?action=create&action=delete repo:org.bloknote.osm.opinion?action=create&action=delete repo:org.bloknote.actor.settings?action=create&action=update repo:community.lexicon.rss.subscription?action=create&action=delete repo:site.standard.graph.subscription?action=create&action=delete space:org.bloknote.private.logbook?collection=org.bloknote.logbook.tick&collection=org.bloknote.osm.rating&manage=create space:org.bloknote.private.lists?collection=org.bloknote.osm.list&manage=create blob:* repo:app.bsky.actor.profile?action=create&action=update rpc:app.bsky.actor.getPreferences?l=*";

/** Boulder scales of the org.bloknote.defs vocabulary: they pick the tick's `boulderScale` field over `routeScale` (issue #542) */
const BOULDER_DEF_SCALES = new Set(["font", "hueco"]);

/** Resolved page URLs of site.standard.publication records, by AT-URI, cached for the session */
const publicationPageUrls = new Map<string, Promise<string | undefined>>();

/**
 * Resolves the page URL a site.standard publication record points at (issue #593): the publication
 * lives in its publisher's repo, so it is fetched through the DID's PDS with public endpoints.
 * Failures resolve to undefined and are retried on the next lookup.
 */
function publicationPageUrl(atUri: string): Promise<string | undefined> {
  let pending = publicationPageUrls.get(atUri);
  if (!pending) {
    pending = (async () => {
      const match = /^at:\/\/(?<repo>[^/]+)\/(?<collection>[^/]+)\/(?<rkey>[^/]+)$/.exec(atUri)?.groups;
      if (!match) return undefined;
      const { repo = "", collection = "", rkey = "" } = match;
      if (!repo || !collection || !rkey) return undefined;
      const pds = await fetch(`https://plc.directory/${repo}`)
        .then((res) => (res.ok ? res.json() : undefined))
        .then((doc) => doc?.service?.find((service: { id: string }) => service.id === "#atproto_pds")?.serviceEndpoint)
        .catch(() => undefined);
      if (!pds) return undefined;
      const query = new URLSearchParams({ repo, collection, rkey });
      const res = await fetch(`${pds}/xrpc/com.atproto.repo.getRecord?${query}`).catch(() => undefined);
      if (!res?.ok) return undefined;
      const value = (await res.json().catch(() => undefined))?.value as { url?: string } | undefined;
      return value?.url;
    })();
    pending.catch(() => publicationPageUrls.delete(atUri));
    publicationPageUrls.set(atUri, pending);
  }
  return pending;
}

interface AtProtoSession {
  did: string;
  handle?: string;
}

export interface LocalStarEntry extends StarRecord {
  uri?: string;
  label?: string;
}

export interface LocalListEntry extends ListRecord {
  uri?: string;
}

export interface LocalTickEntry extends TickRecord {
  uri?: string;
  label?: string;
  /** Deterministic local id (see tickLocalId), used to reference ticks in URLs */
  localId?: string;
}

export interface LocalCommentEntry extends CommentRecord {
  uri?: string;
  /** Cid of the remote record: replying to the comment references it with a strong ref (issue #438) */
  cid?: string;
  author?: string;
  label?: string;
}

export interface LocalRatingEntry extends RatingRecord {
  uri?: string;
  label?: string;
}

interface LocalOpinionEntry extends OpinionRecord {
  uri?: string;
  label?: string;
}

interface LocalRssSubscriptionEntry extends RssSubscriptionRecord {
  uri?: string;
}

interface LocalSiteStandardSubscriptionEntry extends SiteStandardSubscriptionRecord {
  uri?: string;
}

/** A feed subscription found in one of the common subscription lexicons (issue #593) */
interface FeedSubscriptionEntry {
  /** The subscribed feed or page URL, as written by the source lexicon */
  url: string;
  /** AT-URI of the subscription record in the user's repo, when it must be deleted to unsubscribe */
  uri?: string;
  /** Collection the record came from */
  collection: string;
}

/**
 * Provides the locally stored grading-scale preferences, used to seed the settings record on
 * first sync and to complete records created before the scale fields existed (issue #238).
 * Registered by grading-scales.svelte.ts: a direct import would create an import cycle.
 */
let localScaleFields: () => Partial<SettingsRecord> = () => ({});
export function registerLocalScaleFields(provider: () => Partial<SettingsRecord>) {
  localScaleFields = provider;
}

/** Current local appearance, language and grading scales, used to seed the account settings on first sync */
function localSettings(): SettingsRecord {
  if (!browser) return {};
  const mode = localStorage.getItem("bloknote:mode");
  const locale = localStorage.getItem("bloknote:locale");
  return {
    ...localScaleFields(),
    ...(mode === "light" || mode === "dark" || mode === "system" ? { mode } : {}),
    ...(locale ? { locale } : {}),
  };
}

function readJson<T>(key: string, fallback: T): T {
  if (!browser) return fallback;
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? "null");
    return raw ?? fallback;
  } catch {
    return fallback;
  }
}

function loadSession(): AtProtoSession | undefined {
  const raw = readJson<AtProtoSession | null>(SESSION_STORAGE_KEY, null);
  if (raw && typeof raw.did === "string") return raw;
  return undefined;
}

/** Handles previously used to sign in on this device, for the login input autocomplete (issue #232) */
export function previousHandles(): string[] {
  return readJson<unknown[]>(HANDLES_STORAGE_KEY, []).filter((h): h is string => typeof h === "string" && !!h);
}

function rememberHandle(handle: string | undefined) {
  if (!browser || !handle) return;
  const handles = previousHandles().filter((h) => h !== handle);
  localStorage.setItem(HANDLES_STORAGE_KEY, JSON.stringify([handle, ...handles].slice(0, 5)));
}

export function sameElementRef(a: OsmElementRef | undefined, b: OsmElementRef | undefined): boolean {
  if (!a || !b) return false;
  return a.type === b.type && a.id === b.id;
}

/** True when the logbook holds at least one tick of the given element (issues #451, #598).
 * Reactive: it reads the ticks list, so callers re-render when the ticks change. */
export function elementTicked(subject: OsmElementRef): boolean {
  return atproto.ticks.some((tick) => sameElementRef(tick.subject, subject));
}

/** Whether the list already embeds the given element (issue #382) */
function listContains(list: { items: OsmElementRef[] }, feature: OsmFeature): boolean {
  const ref: OsmElementRef = { type: feature.type, id: feature.id };
  return list.items.some((item) => sameElementRef(item, ref));
}

/** The record stored in the PDS: the local-only fields (uri) are stripped */
function remoteListRecord(entry: LocalListEntry): ListRecord {
  return {
    name: entry.name,
    ...(entry.description ? { description: entry.description } : {}),
    items: entry.items,
    ...(entry.createdAt ? { createdAt: entry.createdAt } : {}),
  };
}

/** True when a record uri points into a private space (at:space/) instead of the public repo (at://) */
function isSpaceRecordUri(uri: string): boolean {
  return uri.startsWith("at:space/");
}

/** The space reference (at:space/authority/type/skey) of an at:space record uri */
function spaceRefOfRecordUri(uri: string): string {
  return uri.split("/").slice(0, 4).join("/");
}

/** Deterministic local id for a tick: stable across PDS re-syncs without polluting the record */
function tickLocalId(entry: LocalTickEntry | TickRecord): string {
  const signature = JSON.stringify({
    subject: entry.subject ?? null,
    name: entry.name ?? null,
    outcome: entry.outcome ?? null,
    sendStyle: entry.sendStyle ?? null,
    attemptStyle: entry.attemptStyle ?? null,
    hangs: entry.hangs ?? null,
    climbedAt: entry.climbedAt,
    createdAt: entry.createdAt,
  });
  // djb2
  let hash = 5381;
  for (let i = 0; i < signature.length; i++) {
    hash = ((hash << 5) + hash + signature.charCodeAt(i)) | 0;
  }
  return `t${(hash >>> 0).toString(36)}`;
}

/**
 * Assigns a stable unique local id to every tick (mutates entries missing or duplicating one).
 * Must run before ticks reach the UI: the ticks list keys its each blocks by localId, and
 * Svelte crashes on duplicate (or undefined) keys.
 */
function ensureTickLocalIds(ticks: LocalTickEntry[]): LocalTickEntry[] {
  const seen = new Set<string>();
  for (const entry of ticks) {
    if (entry.localId && !seen.has(entry.localId)) {
      seen.add(entry.localId);
      continue;
    }
    let id = tickLocalId(entry);
    while (seen.has(id)) id = `${id}x`;
    entry.localId = id;
    seen.add(id);
  }
  return ticks;
}

/** The record stored in the PDS: the local-only fields (uri, label, localId) are stripped */
function remoteTickRecord(entry: LocalTickEntry): TickRecord {
  return {
    ...(entry.subject ? { subject: entry.subject } : {}),
    ...(entry.outcome ? { outcome: entry.outcome } : {}),
    ...(entry.sendStyle ? { sendStyle: entry.sendStyle } : {}),
    ...(entry.attemptStyle ? { attemptStyle: entry.attemptStyle } : {}),
    ...(entry.hangs ? { hangs: entry.hangs } : {}),
    ...(entry.ascentInfo ? { ascentInfo: entry.ascentInfo } : {}),
    climbedAt: entry.climbedAt,
    ...(entry.comment ? { comment: entry.comment } : {}),
    ...(entry.name ? { name: entry.name } : {}),
    ...(entry.grade ? { grade: entry.grade } : {}),
    ...(entry.routeScale ? { routeScale: entry.routeScale } : {}),
    ...(entry.boulderScale ? { boulderScale: entry.boulderScale } : {}),
    ...(entry.locationHint ? { locationHint: entry.locationHint } : {}),
  };
}

/**
 * Ticks written before the location hint became an array are migrated on read: the very first
 * version stored a single crag name (record field "crag"), then a "> "-joined string.
 */
function normalizeTick(entry: LocalTickEntry): LocalTickEntry {
  const migrated =
    "crag" in entry
      ? (() => {
          const { crag, ...rest } = entry as LocalTickEntry & { crag?: string };
          return crag && !rest.locationHint ? { ...rest, locationHint: [crag] } : rest;
        })()
      : entry;
  return typeof migrated.locationHint === "string" ? { ...migrated, locationHint: [migrated.locationHint] } : migrated;
}

/**
 * The OAuth server redirects back to this exact URI: it must stay registered in
 * static/client-metadata.json. The callback params arrive in the URL fragment
 * (response_mode=fragment) and are read by the client init() when the settings page boots
 * (issue #632): a redirect route would drop the fragment before the app starts. resolve()
 * follows the runtime base, so this stays correct on the domain root (issue #487).
 */
const oauthRedirectUri = () => `${location.origin}${resolve("/settings")}?tab=account`;

function createOAuthClient(): Promise<BrowserOAuthClient> {
  const redirectUri = oauthRedirectUri();
  // Loopback clients (localhost dev) use the special hardcoded client_id, while
  // the deployed app points to its hosted client-metadata.json
  const clientId = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)
    ? `http://localhost?redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(OAUTH_SCOPE)}`
    : PRODUCTION_CLIENT_ID;
  return BrowserOAuthClient.load({ clientId, handleResolver: "https://bsky.social" });
}

interface ListRecordsResponse<T> {
  records?: { uri: string; cid?: string; value: T }[];
  cursor?: string;
}

/** Extracts the human-readable error message from an XRPC error response body, if any */
async function xrpcErrorMessage(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { message?: string };
    return data.message ? `: ${data.message}` : "";
  } catch {
    return "";
  }
}

/**
 * Grade snapshot stored on a tick (issue #747): the route's grade as tagged when it was climbed,
 * so the log still shows in the difficulty charts when its route is missing from the local dataset
 * or gone from OSM. Only the raw value is stored: the scale is detected from the value on read.
 */
function gradeSnapshot(feature: OsmFeature): { grade?: string } {
  const grade = getGrade(feature.tags ?? {})?.v.v;
  return grade ? { grade } : {};
}

class AtProtoClient {
  session = $state<AtProtoSession | undefined>(loadSession());
  initializing = $state(false);
  /** Avatar URL of the connected Bluesky account, from the public profile (issue #273) */
  avatar = $state<string>();
  /** Display name of the connected Bluesky account, from the public profile (issue #491) */
  displayName = $state<string>();
  /**
   * Set when the PDS rejects a write with HTTP 403: the session was authorized
   * before some of the currently required scopes existed and must be re-granted
   * by disconnecting and reconnecting the account (issue #227).
   */
  needsNewPermissions = $state(false);
  /**
   * Set when the OAuth session expired by itself (token refresh failed): the locally cached ticks
   * remain visible, but PDS writes need a reconnection (issue #379).
   */
  sessionExpired = $state(false);
  /**
   * Whether the ticks and ratings live in the account's private space instead of the public
   * repository, discovered from the account on every sync (issue #313).
   */
  logbookPrivate = $state(false);
  /** True while the logbook records are being moved between the public repository and the private space */
  logbookPrivacyBusy = $state(false);
  ticks = $state<LocalTickEntry[]>(
    ensureTickLocalIds(readJson<LocalTickEntry[]>(TICKS_STORAGE_KEY, []).map(normalizeTick)),
  );
  stars = $state<LocalStarEntry[]>(readJson<LocalStarEntry[]>(STARS_STORAGE_KEY, []));
  lists = $state<LocalListEntry[]>(readJson<LocalListEntry[]>(LISTS_STORAGE_KEY, []));
  comments = $state<LocalCommentEntry[]>(readJson<LocalCommentEntry[]>(COMMENTS_STORAGE_KEY, []));
  ratings = $state<LocalRatingEntry[]>(readJson<LocalRatingEntry[]>(RATINGS_STORAGE_KEY, []));
  opinions = $state<LocalOpinionEntry[]>(readJson<LocalOpinionEntry[]>(OPINIONS_STORAGE_KEY, []));
  /** Appearance and language synced from the ATProto account, applied by the root layout (issue #187) */
  settings = $state<SettingsRecord | undefined>(undefined);
  /**
   * The settings record as last read from the server: the only values the root layout applies as
   * remote changes (issue #702). The `settings` mirror also receives the local echoes of
   * `saveSettings` and stale in-flight reads, which must never revert a local change.
   */
  remoteSettings = $state<SettingsRecord | undefined>(undefined);
  /**
   * Preferred languages of the connected Bluesky account, from app.bsky.actor.getPreferences
   * (issue #284): used to prompt for translations of languages the app does not offer yet.
   */
  bskyLanguages = $state<string[]>([]);

  #client?: BrowserOAuthClient;
  /** Why the last client initialization failed, reported by the next sign-in (issue #738) */
  #initError?: unknown;
  #oauthSession?: OAuthSession;
  #ready?: Promise<void>;
  /** The private logbook space of the account (at:space uri) or undefined when there is none, resolved once per session (issue #313) */
  #logbookSpace?: Promise<string | undefined>;
  /** The private lists space of the account (at:space uri) or undefined when there is none, resolved once per session (issue #644) */
  #listsSpace?: Promise<string | undefined>;
  /** Last successful #hydrate, used to rate-limit the background re-syncs */
  #lastHydrateAt = 0;
  #syncing?: Promise<void>;
  /** URIs of ticks edited while offline: pushed to the PDS by the next #hydrate (issue #282) */
  #pendingTickEdits = new Set<string>(readJson<string[]>(TICK_EDITS_STORAGE_KEY, []));
  /** URIs of ticks deleted while offline: deleted from the PDS by the next #hydrate (issue #282) */
  #pendingTickDeletes = new Set<string>(readJson<string[]>(TICK_DELETES_STORAGE_KEY, []));
  /** URIs of bookmark lists deleted while offline: deleted from the PDS by the next #hydrate (issue #783) */
  #pendingListDeletes = new Set<string>(readJson<string[]>(LIST_DELETES_STORAGE_KEY, []));
  /** Set after a settings write fails (e.g. a session authorized before the settings permission existed) */
  #settingsWriteFailed = false;
  /** When the user last changed a synced setting locally, and when the running settings read started:
   * a read that started before a local change is stale and must not be applied (issue #702) */
  #settingsChangedAt = 0;
  #settingsReadStartedAt = 0;
  /** True while a settings PUT is in flight: a read resolving during it would fetch the old record (issue #702) */
  #settingsPushInFlight = false;

  constructor() {
    if (browser) {
      this.initializing = true;
      // Drop legacy app-password sessions: logging in now requires the full
      // OAuth flow and no longer uses credentials stored in localStorage
      const legacy = localStorage.getItem(SESSION_STORAGE_KEY);
      if (legacy && legacy.includes("accessJwt")) localStorage.removeItem(SESSION_STORAGE_KEY);
      this.#start();
      // Keep the local copies in sync with the PDS: records deleted upstream (e.g. from pds.ls)
      // must disappear from the app without requiring a manual reload.
      window.addEventListener("online", () => this.maybeSync(true));
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") this.maybeSync();
      });
    }
  }

  /** Time after which coming back to the tab triggers a new PDS sync */
  static #HYDRATE_INTERVAL = 5 * 60 * 1000;

  /**
   * Re-syncs the records from the PDS in the background: on connection regain, and when the tab
   * becomes visible again after {@link AtProtoClient.#HYDRATE_INTERVAL}. No-op when offline,
   * logged out, or when a sync already ran recently.
   */
  maybeSync(force = false) {
    if (!browser || !this.session || this.#syncing || !navigator.onLine) return;
    if (!force && Date.now() - this.#lastHydrateAt < AtProtoClient.#HYDRATE_INTERVAL) return;
    this.#syncing = this.#hydrate().finally(() => (this.#syncing = undefined));
  }

  get configured(): boolean {
    return !this.initializing && !!this.session && !!this.#oauthSession;
  }

  /** Completes the OAuth callback / restores the last session, then hydrates records from the PDS */
  async #start(): Promise<void> {
    this.#ready ??= (async () => {
      this.#client ??= await createOAuthClient();
      const result = await this.#client.init();
      if (result) {
        await this.#activate(result.session);
        this.#redirectAfterOAuth();
      } else {
        // No session to restore: a stale localStorage mirror of a previous session would keep the
        // app looking logged in while everything gated on `configured` reports otherwise — the
        // dialogs showed a login prompt next to visible logs (issue #777 followup). Drop the
        // mirror so the login forms show consistently; the cached logs stay visible either way
        // (issues #548 and #379), and a new sign-in re-hydrates them from the PDS.
        this.#clearSession();
      }
    })();
    // The restore involves network requests that can hang instead of failing (e.g. right after an
    // app-update reload, issue #548): stop showing the initializing spinner after a while, so the
    // login form and the locally cached logs appear. The await below still runs to completion, so
    // a late successful init keeps activating the session in the background.
    setTimeout(() => (this.initializing = false), 10_000);
    try {
      await this.#ready;
    } catch (error) {
      console.error("ATProto session initialization failed", error);
      // Tried again by the next call (issue #738): an installed app can start before the
      // network is up, and the client could otherwise never be created for the whole session
      this.#ready = undefined;
      this.#initError = error;
      this.#oauthSession = undefined;
      this.session = undefined;
      sessionStorage.removeItem(RETURN_STORAGE_KEY);
    } finally {
      this.initializing = false;
    }
  }
  #redirectAfterOAuth() {
    const stored = sessionStorage.getItem(RETURN_STORAGE_KEY);
    sessionStorage.removeItem(RETURN_STORAGE_KEY);
    if (!stored) return;
    const returnTo = atprotoReturnPath(stored, location.origin);
    if (returnTo && returnTo !== `${location.pathname}${location.search}${location.hash}`) {
      location.replace(returnTo);
    }
  }

  async #activate(oauthSession: OAuthSession) {
    this.#oauthSession = oauthSession;
    this.needsNewPermissions = false;
    this.sessionExpired = false;
    const stored = loadSession();
    const handle = stored?.did === oauthSession.did ? stored.handle : await this.#fetchHandle(oauthSession.did);
    this.session = { did: oauthSession.did, handle };
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(this.session));
    rememberHandle(handle);
    // The avatar, display name and PDS records load in the background: the locally cached logs are
    // already visible, and blocking the session restore on the whole hydration chain kept the
    // logbook behind its loader for seconds with many ticks (issue #671). Hydration failures are
    // logged inside #hydrate and retried by the next background sync.
    // The avatar and display name come from the public Bluesky profile, not the scoped session
    // (issues #273 and #491)
    void this.#fetchBskyProfile(oauthSession.did).then((profile) => {
      this.avatar = profile?.avatar;
      // An empty Bluesky displayName must fall back to the session handle, not render blank (issue #552)
      this.displayName = profile?.displayName || undefined;
    });
    void this.#hydrate();
  }

  /** Reads the public Bluesky profile of the account for its avatar and display name (issue #273) */
  async #fetchBskyProfile(did: string): Promise<{ avatar?: string; displayName?: string } | undefined> {
    try {
      const res = await fetch(
        `https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`,
      );
      if (!res.ok) return undefined;
      const data = (await res.json()) as { avatar?: string; displayName?: string };
      return { avatar: data.avatar, displayName: data.displayName };
    } catch {
      return undefined;
    }
  }

  /**
   * The DIDs the connected account follows, through the public Bluesky AppView (issue #596): the
   * social graph is public data, so no extra OAuth scope is needed. Paginated at 100 per page,
   * capped at 20 pages (2,000 follows). Resolves undefined when unreachable (offline).
   */
  async fetchFollowDids(): Promise<string[] | undefined> {
    const did = this.session?.did;
    if (!did) return undefined;
    const follows: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const query = new URLSearchParams({ actor: did, limit: "100" });
      if (cursor) query.set("cursor", cursor);
      try {
        const res = await fetch(`https://public.api.bsky.app/xrpc/app.bsky.graph.getFollows?${query}`);
        if (!res.ok) return undefined;
        const data = (await res.json()) as {
          follows?: { did: string }[];
          cursor?: string;
        };
        follows.push(...(data.follows ?? []).map((follow) => follow.did));
        cursor = data.cursor;
        if (!cursor) break;
      } catch {
        return undefined;
      }
    }
    return follows;
  }

  async #fetchHandle(did: string): Promise<string | undefined> {
    try {
      const res = await this.#xrpc(`/xrpc/com.atproto.repo.describeRepo?repo=${encodeURIComponent(did)}`);
      if (!res.ok) return undefined;
      const data = (await res.json()) as { handle?: string };
      return data.handle || undefined;
    } catch {
      return undefined;
    }
  }

  #clearSession() {
    this.#oauthSession = undefined;
    this.session = undefined;
    this.avatar = undefined;
    this.displayName = undefined;
    this.bskyLanguages = [];
    if (browser) localStorage.removeItem(SESSION_STORAGE_KEY);
  }

  /** XRPC call against the user's PDS via the DPoP-bound OAuth session */
  async #xrpc(path: string, init?: RequestInit): Promise<Response> {
    const session = this.#oauthSession;
    if (!session) throw new Error("Atmosphere is not configured");
    // Never touch the session while offline: a failing token refresh would clear it and log the
    // user out, while the write could simply be kept locally and replayed once back online (#282)
    if (browser && !navigator.onLine) throw new Error("You are offline");
    try {
      return await session.fetchHandler(path, init);
    } catch (error) {
      if (
        error instanceof TokenRevokedError ||
        error instanceof TokenInvalidError ||
        error instanceof TokenRefreshError
      ) {
        this.#clearSession();
        // Keep the local ticks visible and tell the user the connection expired (issue #379)
        this.sessionExpired = true;
        throw new Error("Your Atmosphere session has expired, please log in again");
      }
      throw error;
    }
  }

  /** Pulls the records stored in the user's ATProto repository (PDS): it is the source of truth */
  async #hydrate() {
    const session = this.#oauthSession;
    if (!session) return;
    try {
      // Settings and Bluesky languages do not feed the merge: they load alongside the record
      // listings instead of extending the wait before the merged logs appear (issue #671)
      const settingsReady = this.#fetchRemoteSettings();
      // Preferred languages of the Bluesky account, fetched once per session (issue #284)
      const languagesReady =
        this.bskyLanguages.length === 0
          ? this.#fetchBskyLanguages().then((languages) => (this.bskyLanguages = languages))
          : Promise.resolve();
      // The ticks and ratings of accounts that opted out of public logging live in their private
      // space instead of the public repository (issue #313)
      this.logbookPrivate = (await this.#logbookSpaceRef()) !== undefined;
      const [remoteTicks, remoteStars, remoteLists, remoteComments, remoteRatings, remoteOpinions] = await Promise.all([
        this.#listLogbookRecords<LocalTickEntry>(TICK_COLLECTION).then((ticks) => ticks.map(normalizeTick)),
        this.#listRemote<LocalStarEntry>(STAR_COLLECTION),
        this.#listLists(),
        this.#listRemote<LocalCommentEntry>(COMMENT_COLLECTION),
        this.#listLogbookRecords<LocalRatingEntry>(RATING_COLLECTION),
        this.#listRemote<LocalOpinionEntry>(OPINION_COLLECTION),
      ]);
      await Promise.all([settingsReady, languagesReady]);
      // Keep the cached labels and the local-only entries (never uploaded), then let the PDS win.
      // Local entries carrying a uri that the PDS does not return anymore were deleted upstream
      // (e.g. from pds.ls) and are dropped: the PDS is the source of truth.
      const merge = <T extends { uri?: string; label?: string; localId?: string }>(local: T[], remote: T[]): T[] => {
        const labels = new Map(local.filter((e) => e.uri).map((e) => [e.uri!, e.label]));
        const localIds = new Map(local.filter((e) => e.uri && e.localId).map((e) => [e.uri!, e.localId!]));
        // Content signature used to drop stale local copies that duplicate a remote record
        // (caches written by older versions stored remote entries without their uri)
        const signature = (e: T) => JSON.stringify({ ...e, uri: undefined, cid: undefined, label: undefined, localId: undefined });
        const remoteSignatures = new Set(remote.map(signature));
        const localOnly = local.filter((e) => !e.uri && !remoteSignatures.has(signature(e)));
        // Defensive: dedupe remote entries by uri
        const seen = new Set<string>();
        const dedupedRemote = remote.filter((e) => {
          if (!e.uri) return true;
          if (seen.has(e.uri)) return false;
          seen.add(e.uri);
          return true;
        });
        return [...dedupedRemote, ...localOnly].map((e) => ({
          ...e,
          label: e.label ?? (e.uri ? labels.get(e.uri) : undefined),
          localId: e.localId ?? (e.uri ? localIds.get(e.uri) : undefined),
        })) as T[];
      };
      const mergedTicks = merge(this.ticks, remoteTicks as LocalTickEntry[])
        // Ticks deleted while offline stay deleted: the PDS copy is removed by #replayPendingTickWrites
        .filter((entry) => !entry.uri || !this.#pendingTickDeletes.has(entry.uri));
      // linkTick can attach a tick to a locally created element, which only has a temporary id
      // until the changeset is pushed (issue #154): the PDS record is deliberately left without
      // a subject in the meantime and updated by remapTickSubjects after the push. A re-sync
      // before the push must therefore not drop the locally assigned subject, otherwise the
      // tick falls back into the "Not in the map data" bucket and leaves the places hierarchy.
      const localSubjects = new Map(this.ticks.filter((e) => e.uri && e.subject).map((e) => [e.uri!, e.subject!]));
      for (const entry of mergedTicks) {
        if (!entry.subject && entry.uri && localSubjects.has(entry.uri)) {
          entry.subject = localSubjects.get(entry.uri)!;
        }
      }
      // Local ids are assigned before the assignment: the ticks list keys its each blocks by
      // localId, and a render with pending (undefined) ids between the awaits would crash it
      this.ticks = ensureTickLocalIds(mergedTicks);
      this.stars = merge(this.stars, remoteStars as LocalStarEntry[]);
      this.lists = merge(this.lists, remoteLists as LocalListEntry[])
        // Lists deleted while offline (or with a failed write) stay deleted: the PDS copy is
        // removed by #replayPendingListDeletes (issue #783)
        .filter((entry) => !entry.uri || !this.#pendingListDeletes.has(entry.uri));
      this.comments = merge(this.comments, remoteComments as LocalCommentEntry[]);
      this.ratings = merge(this.ratings, remoteRatings as LocalRatingEntry[]);
      this.opinions = merge(this.opinions, remoteOpinions as LocalOpinionEntry[]);
      // Records logged offline were kept without a uri: push them to the PDS now that we are online
      await Promise.all([
        this.#uploadPending(TICK_COLLECTION, this.ticks),
        this.#uploadPending(STAR_COLLECTION, this.stars),
        this.#uploadPending(LIST_COLLECTION, this.lists),
        this.#uploadPending(COMMENT_COLLECTION, this.comments),
        this.#uploadPending(RATING_COLLECTION, this.ratings),
        this.#uploadPending(OPINION_COLLECTION, this.opinions),
      ]);
      // Then replay the ticks edited or deleted while offline (issue #282), and the lists deleted
      // while offline or whose delete failed (issue #783)
      await this.#replayPendingTickWrites();
      await this.#replayPendingListDeletes();
      this.#persistTicks();
      this.#persistStars();
      this.#persistLists();
      this.#persistComments();
      this.#persistRatings();
      this.#persistOpinions();
      this.#lastHydrateAt = Date.now();
    } catch (error) {
      console.error("Could not load ATProto records from the PDS", error);
    }
  }

  /**
   * Uploads local-only entries (logged offline, missing from the PDS) and stamps them with their uri.
   * A uri-less entry can only be one that never reached the PDS: synced entries carry their uri,
   * and deletes remove the entry (local and remote) in one step.
   */
  async #uploadPending(
    collection: string,
    entries: Array<LocalTickEntry | LocalStarEntry | LocalListEntry | LocalCommentEntry | LocalRatingEntry | LocalOpinionEntry>,
  ) {
    await Promise.allSettled(
      entries
        // Subject-less ticks (routes not on OSM yet, issue #154) are uploaded too
        .filter((e) => !e.uri && (!("subject" in e) || !e.subject || e.subject.id > 0))
        .map(async (e) => {
          const record: Record<string, unknown> = { ...e };
          delete record.uri;
          delete record.cid;
          delete record.label;
          delete record.author;
          delete record.localId;
          e.uri =
            collection === LIST_COLLECTION
              ? // New lists live in the private lists space, which is created on first use (issue #644)
                await this.#createListRecord(record)
              : await this.#createLogbookRecord(collection, record);
        }),
    );
  }

  /**
   * Reads the synced appearance/language settings (org.bloknote.actor.settings, issue #187). When
   * no record exists yet, it is seeded with the current local preferences. Failures never break
   * the records hydration: settings sync is a nice-to-have.
   */
  async #fetchRemoteSettings() {
    try {
      const session = this.#oauthSession;
      if (!session) return;
      this.#settingsReadStartedAt = Date.now();
      const query = new URLSearchParams({ repo: session.did, collection: SETTINGS_COLLECTION, rkey: SETTINGS_RKEY });
      const res = await this.#xrpc(`/xrpc/com.atproto.repo.getRecord?${query}`);
      if (res.ok) {
        const data = (await res.json()) as { value?: SettingsRecord };
        // The user changed a setting while the read was in flight, or its push is still running:
        // the fetched record is stale, applying it would revert the local change (issue #702)
        if (this.#settingsChangedAt > this.#settingsReadStartedAt || this.#settingsPushInFlight) return;
        this.remoteSettings = data.value ?? undefined;
        this.settings = data.value ?? undefined;
        if (this.settings) {
          // Records created before the grading-scale fields existed (issue #238) are completed
          // with the local preferences, and a stored default mode "system" is cleaned up
          if (!hasScaleFields(this.settings)) void this.saveSettings(localScaleFields());
          else if (this.settings.mode === "system") void this.saveSettings({});
        }
      } else {
        // No record yet (HTTP 400/404): create one from the current local preferences
        await this.saveSettings(localSettings());
      }
    } catch (error) {
      console.warn("Could not load the settings from the ATProto account", error);
    }
  }

  /**
   * Saves the synced appearance and language preferences to the ATProto account (issue #187).
   * Called when the user changes a synced setting; remote changes are applied without pushing
   * back, so this only ever runs for explicit user edits.
   */
  async saveSettings(patch: SettingsRecord) {
    if (!this.session || this.#settingsWriteFailed) return;
    this.#settingsChangedAt = Date.now();
    const record: SettingsRecord = { ...this.settings, ...patch };
    delete (record as { $type?: string }).$type;
    // `system` is the implicit default: it is never stored in the record (issue #238)
    if (record.mode === "system") delete record.mode;
    this.settings = record;
    // The push is a remote change too: a settings read resolving while it runs would fetch the
    // old record and revert the change (issue #702)
    this.#settingsPushInFlight = true;
    try {
      await this.#putRemoteRecord(SETTINGS_COLLECTION, SETTINGS_RKEY, record);
    } catch (error) {
      // Sessions authorized before the settings permission existed cannot write until re-login
      console.warn("Could not save the settings to the ATProto account", error);
      this.#settingsWriteFailed = true;
    } finally {
      this.#settingsPushInFlight = false;
    }
  }

  /**
   * Reads the language preferences of the Bluesky account (issue #284), proxied to the Bluesky
   * AppView through the PDS. The exact preference record types have changed over time, so every
   * preference carrying a language-code array is honored. Empty on failure: the prompt is a
   * nice-to-have.
   */
  async #fetchBskyLanguages(): Promise<string[]> {
    try {
      const res = await this.#xrpc("/xrpc/app.bsky.actor.getPreferences", {
        headers: { "atproto-proxy": `${BSKY_APPVIEW}#bsky_appview` },
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { preferences?: Record<string, unknown>[] };
      const languages = new Set<string>();
      for (const pref of data.preferences ?? []) {
        for (const [key, value] of Object.entries(pref)) {
          if (!/lang/i.test(key) || !Array.isArray(value)) continue;
          for (const code of value) {
            if (typeof code === "string" && /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/i.test(code)) languages.add(code);
          }
        }
      }
      return [...languages];
    } catch {
      return [];
    }
  }

  async #listRemote<T extends { uri?: string }>(collection: string): Promise<T[]> {
    const session = this.#oauthSession;
    if (!session) throw new Error("Atmosphere is not configured");
    const out: T[] = [];
    let cursor: string | undefined;
    do {
      const query = new URLSearchParams({ repo: session.did, collection, limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const res = await this.#xrpc(`/xrpc/com.atproto.repo.listRecords?${query}`);
      if (!res.ok) throw new Error(`Could not list ${collection} (HTTP ${res.status})${await xrpcErrorMessage(res)}`);
      const data = (await res.json()) as ListRecordsResponse<T>;
      // Keep the record uri: it is required to detect duplicates during merges and to delete records
      // Keep the cid too: replying to a comment references it with a strong ref (issue #438)
      for (const record of data.records ?? []) out.push({ ...record.value, uri: record.uri, cid: record.cid } as T);
      cursor = data.cursor;
    } while (cursor);
    return out;
  }

  /** Starts the ATProto OAuth flow: the user is redirected to their data server to authorize the app */
  async signIn(handle: string, returnTo?: string): Promise<void> {
    await this.#start();
    const cleaned = handle.trim().replace(/^@/, "");
    if (!cleaned) throw new Error("Enter your ATProto handle or DID");
    if (!browser) throw new Error("ATProto is only available in the browser");
    if (!this.#client) {
      const reason = this.#initError instanceof Error ? `: ${this.#initError.message}` : "";
      throw new Error(`Could not reach the login service${reason}. Check your connection and try again.`);
    }
    const target = atprotoReturnPath(returnTo ?? location.href, location.origin);
    if (!target) throw new Error("Cannot return to an external page after login");
    sessionStorage.setItem(RETURN_STORAGE_KEY, target);
    // Never resolves on success: the browser navigates away, and the session is
    // activated by #start() once the OAuth server redirects back to the registered account route
    // The redirect URI is explicit (issue #734): by default the first registered one is used,
    // /settings/account, whose redirect to /settings drops the fragment holding the callback.
    // Picked from the registered ones, which the loopback client of the dev server rewrites.
    const settingsPath = new URL(oauthRedirectUri()).pathname;
    const redirect_uri = this.#client.clientMetadata.redirect_uris.find((uri) => new URL(uri).pathname === settingsPath);
    await this.#client.signIn(cleaned, { redirect_uri });
  }

  async disconnect(): Promise<void> {
    await this.#start();
    const session = this.#oauthSession;
    this.#oauthSession = undefined;
    this.session = undefined;
    localStorage.removeItem(SESSION_STORAGE_KEY);
    this.#clearLocalData();
    this.settings = undefined;
    this.remoteSettings = undefined;
    this.avatar = undefined;
    this.displayName = undefined;
    this.bskyLanguages = [];
    this.#settingsWriteFailed = false;
    this.needsNewPermissions = false;
    this.sessionExpired = false;
    if (session) await session.signOut().catch(() => {});
  }

  /** Clears the locally cached Atmosphere records (ticks, stars, lists, comments, ratings). Settings are kept. */
  #clearLocalData() {
    this.ticks = [];
    this.stars = [];
    this.lists = [];
    this.comments = [];
    this.ratings = [];
    this.opinions = [];
    this.#pendingTickEdits.clear();
    this.#pendingTickDeletes.clear();
    if (browser) {
      localStorage.removeItem(TICKS_STORAGE_KEY);
      localStorage.removeItem(STARS_STORAGE_KEY);
      localStorage.removeItem(LISTS_STORAGE_KEY);
      localStorage.removeItem(COMMENTS_STORAGE_KEY);
      localStorage.removeItem(RATINGS_STORAGE_KEY);
      localStorage.removeItem(OPINIONS_STORAGE_KEY);
      localStorage.removeItem(TICK_EDITS_STORAGE_KEY);
      localStorage.removeItem(TICK_DELETES_STORAGE_KEY);
    }
  }

  /**
   * A PDS write rejected with HTTP 403 (e.g. InsufficientScope) means the session was
   * authorized before some of the currently required scopes existed: the user must
   * disconnect and reconnect their account (issue #227).
   */
  #markInsufficientScope(res: Response) {
    if (res.status === 403) this.needsNewPermissions = true;
  }

  async #createRemoteRecord(collection: string, record: object, rkey?: string): Promise<string> {
    const session = this.#oauthSession;
    if (!session) throw new Error("Atmosphere is not configured");
    const body: Record<string, unknown> = {
      repo: session.did,
      collection,
      // The lexicons are not published to the ATProto lexicon registry yet:
      // disable PDS-side validation, otherwise known PDS instances reject the
      // record with HTTP 400
      validate: false,
      record: { $type: collection, ...record },
    };
    if (rkey) body.rkey = rkey;
    const res = await this.#xrpc("/xrpc/com.atproto.repo.createRecord", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      this.#markInsufficientScope(res);
      throw new Error(
        `Could not save the record to your ATProto repository (HTTP ${res.status})${await xrpcErrorMessage(res)}`,
      );
    }
    const data = (await res.json()) as { uri?: string };
    if (!data.uri) throw new Error("Your ATProto repository did not return a record URI");
    return data.uri;
  }

  /** Overwrites an existing record in the PDS (used to edit ticks, see updateTick) */
  async #putRemoteRecord(collection: string, uri: string, record: object): Promise<void> {
    const session = this.#oauthSession;
    if (!session) throw new Error("Atmosphere is not configured");
    const rkey = uri.split("/").at(-1);
    if (!rkey) throw new Error(`Invalid record URI: ${uri}`);
    const res = await this.#xrpc("/xrpc/com.atproto.repo.putRecord", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo: session.did,
        collection,
        rkey,
        // Same as createRecord: the lexicons are not published yet
        validate: false,
        record: { $type: collection, ...record },
      }),
    });
    if (!res.ok) {
      this.#markInsufficientScope(res);
      throw new Error(
        `Could not update the record in your ATProto repository (HTTP ${res.status})${await xrpcErrorMessage(res)}`,
      );
    }
  }

  async #deleteRemoteRecord(collection: string, uri: string) {
    const session = this.#oauthSession;
    if (!session) throw new Error("Atmosphere is not configured");
    const rkey = uri.split("/").at(-1);
    if (!rkey) throw new Error(`Invalid record URI: ${uri}`);
    const res = await this.#xrpc("/xrpc/com.atproto.repo.deleteRecord", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo: session.did, collection, rkey }),
    });
    if (!res.ok) {
      this.#markInsufficientScope(res);
      throw new Error(
        `Could not delete the record from your ATProto repository (HTTP ${res.status})${await xrpcErrorMessage(res)}`,
      );
    }
  }

  /** The private logbook space of the account (at:space uri) or undefined when there is none (issue #313) */
  #logbookSpaceRef(): Promise<string | undefined> {
    this.#logbookSpace ??= this.#discoverSpace(PRIVATE_LOGBOOK_SPACE_TYPE);
    return this.#logbookSpace;
  }

  /** The private lists space of the account (at:space uri) or undefined when there is none (issue #644) */
  #listsSpaceRef(): Promise<string | undefined> {
    this.#listsSpace ??= this.#discoverSpace(PRIVATE_LISTS_SPACE_TYPE);
    return this.#listsSpace;
  }

  /**
   * Looks a private space of the account up in its spaces (issues #313, #644). Errors (a session
   * without the space scope, a PDS without spaces support, being offline) mean no space.
   */
  async #discoverSpace(spaceType: string): Promise<string | undefined> {
    try {
      const session = this.#oauthSession;
      if (!session) return undefined;
      const query = new URLSearchParams({ spaceType, spaceDid: session.did });
      const res = await this.#xrpc(`/xrpc/com.atproto.space.listSpaces?${query}`);
      if (!res.ok) return undefined;
      const data = (await res.json()) as { spaces?: { space: string }[] };
      return data.spaces?.[0]?.space;
    } catch {
      return undefined;
    }
  }

  /** The account's private space of the given type, creating it on first use (issues #313, #644) */
  async #ensureSpace(spaceType: string): Promise<string> {
    const existing = await this.#discoverSpace(spaceType);
    if (existing) return existing;
    const session = this.#oauthSession;
    if (!session) throw new Error("Atmosphere is not configured");
    const res = await this.#xrpc("/xrpc/com.atproto.space.createSpace", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        spaceType,
        skey: PRIVATE_SPACE_SKEY,
        policy: { $type: "com.atproto.personalspace.policy" },
      }),
    });
    if (!res.ok) {
      this.#markInsufficientScope(res);
      throw new Error(`Could not create your private space (HTTP ${res.status})${await xrpcErrorMessage(res)}`);
    }
    const data = (await res.json()) as { space?: string };
    if (!data.space) throw new Error("Your Atmosphere data server did not return a space reference");
    return data.space;
  }

  /** Lists the account's records of a collection in its private logbook space, paged (issue #313) */
  async #listSpaceRecords(
    space: string,
    collection: string,
  ): Promise<{ collection: string; rkey: string; cid?: string; value: Record<string, unknown> }[]> {
    const session = this.#oauthSession;
    if (!session) throw new Error("Atmosphere is not configured");
    const out: { collection: string; rkey: string; cid?: string; value: Record<string, unknown> }[] = [];
    let cursor: string | undefined;
    do {
      const query = new URLSearchParams({ space, repo: session.did, collection, limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const res = await this.#xrpc(`/xrpc/com.atproto.space.listRecords?${query}`);
      if (!res.ok) {
        throw new Error(
          `Could not list ${collection} in your private space (HTTP ${res.status})${await xrpcErrorMessage(res)}`,
        );
      }
      const data = (await res.json()) as {
        records?: { collection: string; rkey: string; cid?: string; value: Record<string, unknown> }[];
        cursor?: string;
      };
      for (const record of data.records ?? []) out.push(record);
      cursor = data.cursor;
    } while (cursor);
    return out;
  }

  /** Lists the logbook records of a collection, from the private space when the account uses one (issue #313) */
  async #listLogbookRecords<T extends { uri?: string }>(collection: string): Promise<T[]> {
    const session = this.#oauthSession;
    const space = await this.#logbookSpaceRef();
    if (!space || !session) return this.#listRemote<T>(collection);
    const records = await this.#listSpaceRecords(space, collection);
    return records.map(
      (record) =>
        // The space record uri: at:space/authority/type/skey/author/collection/rkey
        ({ ...record.value, uri: `${space}/${session.did}/${record.collection}/${record.rkey}`, cid: record.cid }) as unknown as T,
    );
  }

  /** Creates a record in the private logbook space, returning its at:space record uri (issue #313) */
  async #createSpaceRecord(space: string, collection: string, record: object, rkey?: string): Promise<string> {
    const session = this.#oauthSession;
    if (!session) throw new Error("Atmosphere is not configured");
    const body: Record<string, unknown> = {
      space,
      repo: session.did,
      collection,
      // Same as public records: the lexicons are not published yet
      validate: false,
      record: { $type: collection, ...record },
    };
    if (rkey) body.rkey = rkey;
    const res = await this.#xrpc("/xrpc/com.atproto.space.createRecord", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      this.#markInsufficientScope(res);
      throw new Error(`Could not save the record to your private space (HTTP ${res.status})${await xrpcErrorMessage(res)}`);
    }
    const data = (await res.json()) as { uri?: string };
    const uri = data.uri ?? "";
    const recordRkey = uri.split("/").at(-1);
    if (!recordRkey) throw new Error("Your Atmosphere data server did not return a record uri");
    // Space records are addressed by the at:space form: reconstruct it if the server replied otherwise
    return isSpaceRecordUri(uri) ? uri : `${space}/${session.did}/${collection}/${recordRkey}`;
  }

  async #putSpaceRecord(space: string, collection: string, uri: string, record: object): Promise<void> {
    const session = this.#oauthSession;
    if (!session) throw new Error("Atmosphere is not configured");
    const rkey = uri.split("/").at(-1);
    if (!rkey) throw new Error(`Invalid record uri: ${uri}`);
    const res = await this.#xrpc("/xrpc/com.atproto.space.putRecord", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        space,
        repo: session.did,
        collection,
        rkey,
        validate: false,
        record: { $type: collection, ...record },
      }),
    });
    if (!res.ok) {
      this.#markInsufficientScope(res);
      throw new Error(`Could not update the record in your private space (HTTP ${res.status})${await xrpcErrorMessage(res)}`);
    }
  }

  async #deleteSpaceRecord(space: string, collection: string, uri: string): Promise<void> {
    const session = this.#oauthSession;
    if (!session) throw new Error("Atmosphere is not configured");
    const rkey = uri.split("/").at(-1);
    if (!rkey) throw new Error(`Invalid record uri: ${uri}`);
    const res = await this.#xrpc("/xrpc/com.atproto.space.deleteRecord", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ space, repo: session.did, collection, rkey }),
    });
    if (!res.ok) {
      this.#markInsufficientScope(res);
      throw new Error(`Could not delete the record from your private space (HTTP ${res.status})${await xrpcErrorMessage(res)}`);
    }
  }

  /** Creates a logbook record (tick or rating) in the private space when the account uses one, in the public repository otherwise (issue #313) */
  async #createLogbookRecord(collection: string, record: object, rkey?: string): Promise<string> {
    const space = await this.#logbookSpaceRef();
    if (space) return this.#createSpaceRecord(space, collection, record, rkey);
    return this.#createRemoteRecord(collection, record, rkey);
  }

  /** Updates a record, routed by its uri: at:space/ uris live in a private space (issues #313, #644) */
  async #putRecord(collection: string, uri: string, record: object): Promise<void> {
    if (isSpaceRecordUri(uri)) return this.#putSpaceRecord(spaceRefOfRecordUri(uri), collection, uri, record);
    return this.#putRemoteRecord(collection, uri, record);
  }

  /** Deletes a record, routed by its uri: at:space/ uris live in a private space (issues #313, #644) */
  async #deleteRecord(collection: string, uri: string): Promise<void> {
    if (isSpaceRecordUri(uri)) return this.#deleteSpaceRecord(spaceRefOfRecordUri(uri), collection, uri);
    return this.#deleteRemoteRecord(collection, uri);
  }

  /**
   * Creates a list record: new lists live in the account's private space, which is created on
   * first use (issue #644). The space scope may not be granted yet (the session predates it):
   * the write fails with 403, #markInsufficientScope flags the re-authorization and the entry
   * stays pending until the next sync after it.
   */
  async #createListRecord(record: object, rkey?: string): Promise<string> {
    const space = await this.#ensureSpace(PRIVATE_LISTS_SPACE_TYPE);
    // Cache the space for the rest of the session: it was discovered as absent before the creation
    this.#listsSpace = Promise.resolve(space);
    return this.#createSpaceRecord(space, LIST_COLLECTION, record, rkey);
  }

  /**
   * Lists the bookmark lists from the private lists space and the public repository (issue #644):
   * lists created before the private space existed live in the repository and stay public.
   */
  async #listLists(): Promise<LocalListEntry[]> {
    const session = this.#oauthSession;
    const space = await this.#listsSpaceRef();
    const [repo, privates] = await Promise.all([
      this.#listRemote<LocalListEntry>(LIST_COLLECTION),
      space && session
        ? this.#listSpaceRecords(space, LIST_COLLECTION).catch(() => [])
        : Promise.resolve<{ collection: string; rkey: string; cid?: string; value: Record<string, unknown> }[]>([]),
    ]);
    // The space record uri: at:space/authority/type/skey/author/collection/rkey
    const privateLists = privates.map(
      (record) =>
        ({
          ...record.value,
          uri: `${space}/${session!.did}/${record.collection}/${record.rkey}`,
          cid: record.cid,
        }) as unknown as LocalListEntry,
    );
    return [...privateLists, ...repo];
  }

  /** Repoints the local cache and the pending offline writes of a moved logbook record to its new uri (issue #313) */
  #remapLogbookRecordUri(collection: string, oldUri: string, newUri: string) {
    const entries = collection === TICK_COLLECTION ? this.ticks : collection === RATING_COLLECTION ? this.ratings : [];
    let changed = false;
    for (const entry of entries) {
      if (entry.uri === oldUri) {
        entry.uri = newUri;
        changed = true;
      }
    }
    if (this.#pendingTickEdits.delete(oldUri)) this.#pendingTickEdits.add(newUri);
    if (this.#pendingTickDeletes.delete(oldUri)) this.#pendingTickDeletes.add(newUri);
    if (!changed) return;
    if (collection === TICK_COLLECTION) this.#persistTicks();
    else this.#persistRatings();
  }

  /** Copies the public records of a logbook collection into the private space, keeping their record keys, then deletes them from the repository (issue #313) */
  async #moveLogbookCollectionToSpace(space: string, collection: string): Promise<void> {
    const entries = await this.#listRemote<{ uri?: string; cid?: string }>(collection);
    for (const entry of entries) {
      if (!entry.uri || isSpaceRecordUri(entry.uri)) continue;
      const record: Record<string, unknown> = { ...entry };
      delete record.uri;
      delete record.cid;
      // The record key is preserved, so a record moved back and forth keeps its identity
      const newUri = await this.#createSpaceRecord(space, collection, record, entry.uri.split("/").at(-1));
      await this.#deleteRemoteRecord(collection, entry.uri);
      this.#remapLogbookRecordUri(collection, entry.uri, newUri);
    }
  }

  /** Copies the private space records of a logbook collection back into the public repository, keeping their record keys, then deletes them from the space (issue #313) */
  async #moveLogbookCollectionToRepo(space: string, collection: string): Promise<void> {
    const session = this.#oauthSession;
    if (!session) throw new Error("Atmosphere is not configured");
    for (const record of await this.#listSpaceRecords(space, collection)) {
      const spaceUri = `${space}/${session.did}/${record.collection}/${record.rkey}`;
      await this.#createRemoteRecord(collection, record.value, record.rkey);
      await this.#deleteSpaceRecord(space, collection, spaceUri);
      this.#remapLogbookRecordUri(collection, spaceUri, `at://${session.did}/${collection}/${record.rkey}`);
    }
  }

  /**
   * Moves the ticks and ratings into a private space of the account (issue #313): the space is
   * created on first use, then every public record is copied into it with its original record key
   * and deleted from the public repository. New records are written to the space directly.
   */
  async makeLogbookPrivate(): Promise<void> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    if (this.logbookPrivacyBusy) return;
    this.logbookPrivacyBusy = true;
    try {
      const space = await this.#ensureSpace(PRIVATE_LOGBOOK_SPACE_TYPE);
      this.#logbookSpace = Promise.resolve(space);
      await Promise.all([
        this.#moveLogbookCollectionToSpace(space, TICK_COLLECTION),
        this.#moveLogbookCollectionToSpace(space, RATING_COLLECTION),
      ]);
      this.logbookPrivate = true;
    } finally {
      this.logbookPrivacyBusy = false;
    }
  }

  /** Moves the ticks and ratings back into the public repository and stops using the private space (issue #313) */
  async makeLogbookPublic(): Promise<void> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    if (this.logbookPrivacyBusy) return;
    this.logbookPrivacyBusy = true;
    try {
      const space = await this.#logbookSpaceRef();
      if (!space) {
        this.logbookPrivate = false;
        return;
      }
      await Promise.all([
        this.#moveLogbookCollectionToRepo(space, TICK_COLLECTION),
        this.#moveLogbookCollectionToRepo(space, RATING_COLLECTION),
      ]);
      this.#logbookSpace = Promise.resolve(undefined);
      this.logbookPrivate = false;
    } finally {
      this.logbookPrivacyBusy = false;
    }
  }

  #persistTicks() {
    if (browser) localStorage.setItem(TICKS_STORAGE_KEY, JSON.stringify(this.ticks));
  }

  /** Persists the pending offline tick edits/deletes so they survive a page reload (issue #282) */
  #persistPendingTickWrites() {
    if (!browser) return;
    localStorage.setItem(TICK_EDITS_STORAGE_KEY, JSON.stringify([...this.#pendingTickEdits]));
    localStorage.setItem(TICK_DELETES_STORAGE_KEY, JSON.stringify([...this.#pendingTickDeletes]));
  }

  /**
   * Replays the tick edits and deletes made while offline to the PDS (issue #282). A failed write
   * (still offline, or a session error) keeps the entry pending for the next sync.
   */
  async #replayPendingTickWrites() {
    if (this.#pendingTickEdits.size === 0 && this.#pendingTickDeletes.size === 0) return;
    for (const uri of [...this.#pendingTickEdits]) {
      const entry = this.ticks.find((t) => t.uri === uri);
      if (!entry) {
        this.#pendingTickEdits.delete(uri);
        continue;
      }
      try {
        await this.#putRecord(TICK_COLLECTION, uri, remoteTickRecord(entry));
        this.#pendingTickEdits.delete(uri);
      } catch {
        if (!this.#oauthSession) return;
      }
    }
    for (const uri of [...this.#pendingTickDeletes]) {
      try {
        await this.#deleteRecord(TICK_COLLECTION, uri);
        this.#pendingTickDeletes.delete(uri);
      } catch {
        if (!this.#oauthSession) return;
      }
    }
    this.#persistPendingTickWrites();
  }

  #ensureTickLocalIds() {
    this.ticks = ensureTickLocalIds(this.ticks);
  }

  #persistStars() {
    if (browser) localStorage.setItem(STARS_STORAGE_KEY, JSON.stringify(this.stars));
  }

  #persistLists() {
    if (browser) localStorage.setItem(LISTS_STORAGE_KEY, JSON.stringify(this.lists));
  }

  /** Persists the pending offline list deletes so they survive a page reload (issue #783) */
  #persistPendingListDeletes() {
    if (browser) localStorage.setItem(LIST_DELETES_STORAGE_KEY, JSON.stringify([...this.#pendingListDeletes]));
  }

  /**
   * Replays the bookmark list deletes made while offline (or rejected by the PDS, e.g. a session
   * missing the private-space scope) to the PDS (issue #783). A failed delete keeps the uri
   * pending for the next sync.
   */
  async #replayPendingListDeletes() {
    if (this.#pendingListDeletes.size === 0) return;
    for (const uri of [...this.#pendingListDeletes]) {
      try {
        await this.#deleteRecord(LIST_COLLECTION, uri);
        this.#pendingListDeletes.delete(uri);
      } catch {
        if (!this.#oauthSession) return;
      }
    }
    this.#persistPendingListDeletes();
  }

  #persistComments() {
    if (browser) localStorage.setItem(COMMENTS_STORAGE_KEY, JSON.stringify(this.comments));
  }

  #persistRatings() {
    if (browser) localStorage.setItem(RATINGS_STORAGE_KEY, JSON.stringify(this.ratings));
  }

  #persistOpinions() {
    if (browser) localStorage.setItem(OPINIONS_STORAGE_KEY, JSON.stringify(this.opinions));
  }

  async addTick(
    feature: OsmFeature,
    ascent?: TickAscent,
    comment?: string,
    climbedAt?: string,
  ): Promise<LocalTickEntry> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    const now = new Date().toISOString();
    // Imported ticks (issue #154) can carry the original ascent date
    const climbed = climbedAt ?? now;
    const record: LocalTickEntry = {
      subject: { type: feature.type, id: feature.id },
      // The style is optional: unknown ascent styles are simply not set (issue #274)
      ...(ascent ?? {}),
      climbedAt: climbed,
      label: feature.tags?.name,
      // The grade at tick time, so the log still charts when the route leaves the dataset (issue #747)
      ...gradeSnapshot(feature),
      ...(comment?.trim() ? { comment: comment.trim() } : {}),
    };
    return this.#saveNewTick(record, feature);
  }

  /**
   * Minimal quick tick (issue #253): no date, no ascent style, no comment — the details can be
   * added afterwards from the tick popup or the logbook.
   */
  /** Quick tick (issue #253): a minimal tick with no data, unless an ascent is given — the
   * ticking UI defaults to a redpoint send (issue #450) */
  async addQuickTick(feature: OsmFeature, ascent?: TickAscent): Promise<LocalTickEntry> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    const record: LocalTickEntry = {
      subject: { type: feature.type, id: feature.id },
      label: feature.tags?.name,
      ...(ascent ?? {}),
      // The grade at tick time, so the log still charts when the route leaves the dataset (issue #747)
      ...gradeSnapshot(feature),
    };
    return this.#saveNewTick(record, feature);
  }

  /** Adds the tick locally right away (optimistic UI, issue #282), then uploads it to the PDS.
   * A failed upload (offline, flaky network) leaves the tick pending: #uploadPending pushes it
   * on the next sync. Session errors still surface: the user must log in again. */
  async #saveNewTick(record: LocalTickEntry, feature: OsmFeature): Promise<LocalTickEntry> {
    this.ticks = [record, ...this.ticks];
    this.#ensureTickLocalIds();
    this.#persistTicks();
    const local = this.ticks[0]!;
    if (this.session && feature.id > 0) {
      try {
        local.uri = await this.#createLogbookRecord(TICK_COLLECTION, remoteTickRecord(record));
        this.#persistTicks();
      } catch (error) {
        if (!this.#oauthSession) throw error;
      }
    }
    return local;
  }

  /**
   * Adds a tick for a route that is not on OpenStreetMap (yet): the record carries the route
   * name (and optionally grade and location hint) instead of a subject (issue #154). The ticks
   * list lets the user add the route to OSM later, or link the tick when the route appears in the data.
   */
  async addNameTick(
    tick: { name: string; grade?: string; gradeScale?: string; locationHint?: string[] },
    ascent?: TickAscent,
    comment?: string,
    climbedAt?: string,
  ): Promise<LocalTickEntry> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    const now = new Date().toISOString();
    const record: LocalTickEntry = {
      ...(ascent ?? {}),
      climbedAt: climbedAt ?? now,
      name: tick.name,
      ...(tick.grade ? { grade: tick.grade } : {}),
      // The scale of the grade, when the source logbook stated one (issue #542): a bare numeric
      // grade like "7" is ambiguous without it. Boulder scales land in `boulderScale`, the rest
      // in `routeScale`
      ...(tick.gradeScale
        ? BOULDER_DEF_SCALES.has(tick.gradeScale)
          ? { boulderScale: tick.gradeScale }
          : { routeScale: tick.gradeScale }
        : {}),
      ...(tick.locationHint ? { locationHint: tick.locationHint } : {}),
      ...(comment?.trim() ? { comment: comment.trim() } : {}),
    };
    if (this.#oauthSession) {
      try {
        record.uri = await this.#createLogbookRecord(TICK_COLLECTION, remoteTickRecord(record));
      } catch (error) {
        if (!this.#oauthSession) throw error;
      }
    }
    this.ticks = [record, ...this.ticks];
    this.#ensureTickLocalIds();
    this.#persistTicks();
    return record;
  }

  /** Finds a tick by its local id (used by the "add to OSM" flow, issue #154) */
  findTick(localId: string): LocalTickEntry | undefined {
    return this.ticks.find((t) => t.localId === localId);
  }

  /**
   * Pushes the current local state of a tick to the PDS. The entry is mutated in place first:
   * inline edits (debounced for a few seconds by the caller) land here (issue #154).
   * Uri-less entries (never uploaded) are pushed by #uploadPending on the next sync instead.
   */
  async pushTick(entry: LocalTickEntry): Promise<LocalTickEntry> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    if (entry.uri) {
      try {
        await this.#putRecord(TICK_COLLECTION, entry.uri, remoteTickRecord(entry));
      } catch (error) {
        if (!this.#oauthSession) throw error;
        // Offline or flaky network: the edit stays local and is pushed by the next sync (issue #282)
        this.#pendingTickEdits.add(entry.uri);
        this.#persistPendingTickWrites();
      }
    }
    this.#persistTicks();
    return entry;
  }

  /** Edits a tick (ascent, date, comment) locally and in the PDS when synced. Set `climbedAt` to
   * `null` to delete the date (minimal ticks carry no date, issue #253), and `ascent` to `null`
   * to remove the ascent style (ticks do not need one, issue #274). */
  async updateTick(
    entry: LocalTickEntry,
    patch: { ascent?: TickAscent | null; climbedAt?: string | null; comment?: string },
  ): Promise<LocalTickEntry> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    if (patch.ascent !== undefined) {
      delete entry.outcome;
      delete entry.sendStyle;
      delete entry.attemptStyle;
      delete entry.hangs;
      if (patch.ascent) Object.assign(entry, patch.ascent);
    }
    if (patch.climbedAt !== undefined) {
      if (patch.climbedAt === null) delete entry.climbedAt;
      else entry.climbedAt = patch.climbedAt;
    }
    if (patch.comment !== undefined) {
      const trimmed = patch.comment.trim();
      if (trimmed) entry.comment = trimmed;
      else delete entry.comment;
    }
    if (entry.uri) {
      try {
        await this.#putRecord(TICK_COLLECTION, entry.uri, remoteTickRecord(entry));
      } catch (error) {
        if (!this.#oauthSession) throw error;
        // Offline or flaky network: the edit stays local and is pushed by the next sync (issue #282)
        this.#pendingTickEdits.add(entry.uri);
        this.#persistPendingTickWrites();
      }
    }
    this.#ensureTickLocalIds();
    this.#persistTicks();
    return entry;
  }

  /** Attaches a subject-less tick to an OSM element (e.g. once the route exists in OSM) */
  async linkTick(entry: LocalTickEntry, ref: OsmElementRef, label?: string): Promise<LocalTickEntry> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    entry.subject = ref;
    if (label) entry.label = label;
    // Locally created elements carry a temporary id until their changeset is pushed: the PDS
    // record is only updated then (see remapTickSubjects), never with a temporary reference
    if (entry.uri && ref.id > 0) {
      try {
        await this.#putRecord(TICK_COLLECTION, entry.uri, remoteTickRecord(entry));
      } catch (error) {
        if (!this.#oauthSession) throw error;
      }
    }
    this.#persistTicks();
    return entry;
  }

  /**
   * Called after a changeset push assigned real OSM ids to created elements: the ticks pointing
   * at the temporary ids are remapped locally, and their records are updated on the PDS
   * (issue #154). Ticks that were never uploaded are picked up by the next sync instead.
   */
  async remapTickSubjects(remaps: { type: OsmElementRef["type"]; from: number; to: number }[]): Promise<void> {
    let changed = false;
    for (const entry of this.ticks) {
      if (!entry.subject) continue;
      const remap = remaps.find((r) => r.type === entry.subject!.type && r.from === entry.subject!.id);
      if (!remap) continue;
      entry.subject = { type: entry.subject.type, id: remap.to };
      changed = true;
      if (entry.uri) {
        try {
          await this.#putRecord(TICK_COLLECTION, entry.uri, remoteTickRecord(entry));
        } catch (error) {
          if (!this.#oauthSession) throw error;
        }
      }
    }
    if (changed) this.#persistTicks();
  }

  async addBulkTicks(features: OsmFeature[], ascent: TickAscent, comment?: string): Promise<TickRecord[]> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    const created: LocalTickEntry[] = [];
    for (const feature of features.filter((f) => f.id > 0)) {
      created.push(await this.addTick(feature, ascent, comment));
    }
    return created;
  }

  /**
   * Moves a tick to a replacement OSM element when its original element was deleted or converted:
   * the remote record (if uploaded) is deleted, and a new one is created with the same ascent data.
   */
  async relinkTick(tick: LocalTickEntry, replacement: OsmElementRef): Promise<LocalTickEntry> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    if (tick.uri) await this.#deleteRecord(TICK_COLLECTION, tick.uri);
    this.ticks = this.ticks.filter((t) => t !== tick);
    this.#persistTicks();

    const entry: LocalTickEntry = {
      ...tick,
      uri: undefined,
      label: undefined,
      subject: replacement,
    };
    try {
      entry.uri = await this.#createLogbookRecord(TICK_COLLECTION, remoteTickRecord(entry));
    } catch (error) {
      // Offline: keep the relinked tick locally, #hydrate pushes pending records once back online.
      if (!this.#oauthSession) throw error;
    }
    this.ticks = [entry, ...this.ticks];
    this.#persistTicks();
    return entry;
  }

  /** Deletes a tick from the PDS (when synced) and from the local cache. Deletes that fail while
   * offline are kept pending and replayed by the next sync, so the tick does not reappear (#282). */
  async deleteTick(tick: LocalTickEntry): Promise<void> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    if (tick.uri) {
      try {
        await this.#deleteRecord(TICK_COLLECTION, tick.uri);
      } catch (error) {
        if (!this.#oauthSession) throw error;
        this.#pendingTickDeletes.add(tick.uri);
        this.#pendingTickEdits.delete(tick.uri);
        this.#persistPendingTickWrites();
      }
    }
    this.ticks = this.ticks.filter((t) => t !== tick);
    this.#persistTicks();
  }

  /** Deletes a comment from the PDS (when synced) and from the local cache */
  async deleteComment(comment: LocalCommentEntry): Promise<void> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    if (comment.uri) await this.#deleteRemoteRecord(COMMENT_COLLECTION, comment.uri);
    this.comments = this.comments.filter((c) => c !== comment);
    this.#persistComments();
  }

  /** Deletes a rating from the PDS (when synced) and from the local cache */
  async deleteRating(rating: LocalRatingEntry): Promise<void> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    // Older versions left one rating record per vote on the PDS: remove them all, otherwise a
    // stale copy would keep showing a rating after the removal (issue #553)
    const stale = this.ratings.filter((r) => sameElementRef(r.subject, rating.subject));
    for (const entry of stale) {
      if (entry.uri) await this.#deleteRecord(RATING_COLLECTION, entry.uri);
    }
    this.ratings = this.ratings.filter((r) => !stale.includes(r));
    this.#persistRatings();
  }

  /** Records a suggested value for an OSM field, e.g. a grade opinion (issue #512) */
  async addOpinion(feature: Pick<OsmFeature, "type" | "id" | "tags">, field: string, value: string): Promise<LocalOpinionEntry> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    const entry: LocalOpinionEntry = {
      subject: { type: feature.type, id: feature.id },
      field,
      value,
      createdAt: new Date().toISOString(),
      label: feature.tags?.name,
    };
    // Optimistic UI (issue #283): the opinion applies right away, #uploadPending retries on the
    // next sync when the upload fails (e.g. while offline)
    this.opinions = [entry, ...this.opinions];
    this.#persistOpinions();
    const local = this.opinions[0]!;
    if (feature.id > 0) {
      try {
        local.uri = await this.#createRemoteRecord(OPINION_COLLECTION, {
          subject: entry.subject,
          field: entry.field,
          value: entry.value,
          createdAt: entry.createdAt,
        });
        this.#persistOpinions();
      } catch (error) {
        if (!this.#oauthSession) throw error;
      }
    }
    return entry;
  }

  /** Deletes an opinion from the PDS (when synced) and from the local cache */
  async deleteOpinion(opinion: LocalOpinionEntry): Promise<void> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    if (opinion.uri) await this.#deleteRemoteRecord(OPINION_COLLECTION, opinion.uri);
    this.opinions = this.opinions.filter((o) => o !== opinion);
    this.#persistOpinions();
  }

  isStarred(feature: OsmFeature): boolean {
    return this.stars.some((s) => sameElementRef(s.subject, { type: feature.type, id: feature.id }));
  }

  /**
   * The feed subscriptions of the account (issue #380), loaded on demand and cached for the
   * session: listRecords is a public endpoint, so this stays cheap, but the button is the only
   * consumer and re-fetching on every render would be wasteful.
   */
  #feedSubscriptions?: Promise<FeedSubscriptionEntry[]>;

  listFeedSubscriptions(): Promise<FeedSubscriptionEntry[]> {
    this.#feedSubscriptions ??= this.#listFeedSubscriptions();
    return this.#feedSubscriptions;
  }

  /**
   * Subscriptions across the common lexicons (issue #593): community.lexicon.rss.subscription is
   * what this app writes, plus the site.standard publication subscriptions another reader may have
   * written, resolved to the page URL of their publication.
   */
  async #listFeedSubscriptions(): Promise<FeedSubscriptionEntry[]> {
    const [rss, standard] = await Promise.all([
      this.#listRemote<LocalRssSubscriptionEntry>(RSS_SUBSCRIPTION_COLLECTION),
      this.#listRemote<LocalSiteStandardSubscriptionEntry>(SITE_STANDARD_SUBSCRIPTION_COLLECTION).catch(() => []),
    ]);
    const entries: FeedSubscriptionEntry[] = rss.map((record) => ({
      url: record.url,
      uri: record.uri,
      collection: RSS_SUBSCRIPTION_COLLECTION,
    }));
    for (const record of standard) {
      const url = await publicationPageUrl(record.publication);
      if (url) entries.push({ url, uri: record.uri, collection: SITE_STANDARD_SUBSCRIPTION_COLLECTION });
    }
    return entries;
  }

  /**
   * Subscribes to or unsubscribes from the RSS feed of a region (issue #380) by writing a
   * community.lexicon.rss.subscription record to the PDS. Subscriptions already set in the other
   * common lexicon (site.standard.graph.subscription) are detected and cleaned up instead of
   * leaving duplicates behind (issue #593). Returns the new subscribed state.
   */
  async toggleFeedSubscription(feedUrl: string, pageUrl: string): Promise<boolean> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    const entries = await this.listFeedSubscriptions();
    const existing = entries.filter((entry) => entry.url === feedUrl || entry.url === pageUrl);
    this.#feedSubscriptions = undefined;
    if (existing.length > 0) {
      for (const entry of existing) {
        if (entry.uri) await this.#deleteRemoteRecord(entry.collection, entry.uri);
      }
      return false;
    }
    await this.#createRemoteRecord(RSS_SUBSCRIPTION_COLLECTION, {
      url: feedUrl,
      siteUrl: pageUrl,
      createdAt: new Date().toISOString(),
    });
    return true;
  }

  async toggleStar(feature: OsmFeature): Promise<boolean> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    const ref: OsmElementRef = { type: feature.type, id: feature.id };
    const existing = this.stars.find((s) => sameElementRef(s.subject, ref));
    if (existing) {
      if (existing.uri) await this.#deleteRemoteRecord(STAR_COLLECTION, existing.uri);
      this.stars = this.stars.filter((s) => !sameElementRef(s.subject, ref));
      this.#persistStars();
      return false;
    }

    const entry: LocalStarEntry = {
      subject: ref,
      createdAt: new Date().toISOString(),
      label: feature.tags?.name,
    };
    // Optimistic UI (issue #283): the bookmark appears right away, the upload is retried by
    // #uploadPending on the next sync when it fails (e.g. while offline)
    this.stars = [entry, ...this.stars];
    this.#persistStars();
    const local = this.stars[0]!;
    if (this.session && feature.id > 0) {
      try {
        local.uri = await this.#createRemoteRecord(STAR_COLLECTION, {
          subject: entry.subject,
          createdAt: entry.createdAt,
        });
        this.#persistStars();
      } catch (error) {
        if (!this.#oauthSession) throw error;
      }
    }
    return true;
  }

  /** Bookmarks many features at once: already bookmarked ones are skipped (issue #403) */
  async addBulkStars(features: OsmFeature[]): Promise<number> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    let added = 0;
    for (const feature of features) {
      if (await this.toggleStar(feature)) added++;
    }
    return added;
  }

  // -------------------------------------------------------------------------------------------
  // Bookmark lists (org.bloknote.osm.list, issue #382): named, self-contained lists of OSM
  // elements ("Summer vacation 2027"). The items are embedded in the record, so a single
  // fetch shows the whole list.
  // -------------------------------------------------------------------------------------------

  listsContaining(feature: OsmFeature): LocalListEntry[] {
    return this.lists.filter((list) => listContains(list, feature));
  }

  /** Whether the list is a public repository record: lists in the private space (and pending ones) are private (issue #644) */
  isListPublic(list: LocalListEntry): boolean {
    return list.uri !== undefined && !isSpaceRecordUri(list.uri);
  }

  /**
   * Moves a list between the private space and the public repository, keeping its record key
   * (issue #644). Lists created since #644 start private; lists created before lived in the
   * repository and stay public until explicitly made private.
   */
  async setListPublic(list: LocalListEntry, isPublic: boolean): Promise<void> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    if (!list.uri || this.isListPublic(list) === isPublic) return;
    const rkey = list.uri.split("/").at(-1);
    if (isPublic) {
      const space = spaceRefOfRecordUri(list.uri);
      const newUri = await this.#createRemoteRecord(LIST_COLLECTION, remoteListRecord(list), rkey);
      await this.#deleteSpaceRecord(space, LIST_COLLECTION, list.uri);
      list.uri = newUri;
    } else {
      const space = await this.#ensureSpace(PRIVATE_LISTS_SPACE_TYPE);
      this.#listsSpace = Promise.resolve(space);
      const newUri = await this.#createSpaceRecord(space, LIST_COLLECTION, remoteListRecord(list), rkey);
      await this.#deleteRemoteRecord(LIST_COLLECTION, list.uri);
      list.uri = newUri;
    }
    this.#persistLists();
  }

  async createList(name: string, description?: string): Promise<LocalListEntry> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    const trimmed = name.trim();
    if (!trimmed) throw new Error("Enter a list name");
    const record: LocalListEntry = {
      name: trimmed,
      items: [],
      ...(description?.trim() ? { description: description.trim() } : {}),
      createdAt: new Date().toISOString(),
    };
    // Optimistic UI (issue #283): the list shows up right away, #uploadPending pushes it on the
    // next sync when the upload fails (e.g. while offline)
    if (this.#oauthSession) {
      try {
        record.uri = await this.#createListRecord(remoteListRecord(record));
      } catch (error) {
        if (!this.#oauthSession) throw error;
      }
    }
    this.lists = [record, ...this.lists];
    this.#persistLists();
    // Return the reactive proxy stored in the list, not the raw record: mutating the raw object
    // would not trigger updates, so the popup could not show or change the selection (issue #489)
    return this.lists[0]!;
  }

  /** Edits the list name/description locally and in the PDS when synced */
  async updateList(
    list: LocalListEntry,
    patch: { name?: string; description?: string | null },
  ): Promise<LocalListEntry> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    if (patch.name !== undefined) {
      const trimmed = patch.name.trim();
      if (!trimmed) throw new Error("Enter a list name");
      list.name = trimmed;
    }
    if (patch.description !== undefined) {
      if (patch.description === null) delete list.description;
      else list.description = patch.description.trim();
    }
    if (list.uri) {
      try {
        await this.#putRecord(LIST_COLLECTION, list.uri, remoteListRecord(list));
      } catch (error) {
        if (!this.#oauthSession) throw error;
      }
    }
    this.#persistLists();
    return list;
  }

  /**
   * Deletes a list optimistically (issue #283): the list disappears right away, and the remote
   * record is deleted when a session is available. A failed delete (offline, or a session missing
   * the private-space scope) keeps the uri pending for the next sync, so the deletion is not lost
   * and the list does not come back on reload (issue #783). Works without a session too: the
   * locally cached lists stay deletable while the session is down.
   */
  async deleteList(list: LocalListEntry): Promise<void> {
    this.lists = this.lists.filter((l) => l !== list);
    this.#persistLists();
    if (list.uri) {
      try {
        await this.#deleteRecord(LIST_COLLECTION, list.uri);
      } catch {
        this.#pendingListDeletes.add(list.uri);
        this.#persistPendingListDeletes();
      }
    }
  }

  /** Restores a deleted list: the record is written back at its previous uri (issue #489) */
  async restoreList(list: LocalListEntry): Promise<void> {
    if (list.uri) {
      // An undo of a list whose delete is still pending: writing the record back supersedes it
      this.#pendingListDeletes.delete(list.uri);
      this.#persistPendingListDeletes();
      try {
        await this.#putRecord(LIST_COLLECTION, list.uri, remoteListRecord(list));
      } catch (error) {
        if (!this.#oauthSession) throw error;
      }
    }
    if (!this.lists.some((l) => (list.uri ? l.uri === list.uri : l === list))) {
      this.lists = [list, ...this.lists];
      this.#persistLists();
    }
  }

  /** Adds the element to the list, or removes it when already in. Returns whether it is now in the list */
  async toggleListItem(list: LocalListEntry, feature: OsmFeature): Promise<boolean> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    const ref: OsmElementRef = { type: feature.type, id: feature.id };
    const inList = listContains(list, feature);
    list.items = inList ? list.items.filter((item) => !sameElementRef(item, ref)) : [...list.items, ref];
    if (list.uri) {
      try {
        await this.#putRecord(LIST_COLLECTION, list.uri, remoteListRecord(list));
      } catch (error) {
        if (!this.#oauthSession) throw error;
      }
    }
    this.#persistLists();
    return !inList;
  }

  /** Removes one item from the list, keeping the rest intact (issue #573) */
  async removeListItem(list: LocalListEntry, ref: OsmElementRef): Promise<void> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    list.items = list.items.filter((item) => !sameElementRef(item, ref));
    if (list.uri) {
      try {
        await this.#putRecord(LIST_COLLECTION, list.uri, remoteListRecord(list));
      } catch (error) {
        if (!this.#oauthSession) throw error;
      }
    }
    this.#persistLists();
  }

  /** Puts a removed item back into the list (issue #573) */
  async restoreListItem(list: LocalListEntry, ref: OsmElementRef): Promise<void> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    if (!list.items.some((item) => sameElementRef(item, ref))) list.items = [...list.items, ref];
    if (list.uri) {
      try {
        await this.#putRecord(LIST_COLLECTION, list.uri, remoteListRecord(list));
      } catch (error) {
        if (!this.#oauthSession) throw error;
      }
    }
    this.#persistLists();
  }

  async addComment(feature: OsmFeature, text: string, reply?: { uri: string; cid: string }): Promise<LocalCommentEntry> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    const trimmed = text.trim();
    if (!trimmed) throw new Error("Enter a comment");
    const entry: LocalCommentEntry = {
      subject: { type: feature.type, id: feature.id },
      text: trimmed,
      createdAt: new Date().toISOString(),
      author: this.session.handle ?? this.session.did,
      label: feature.tags?.name,
      // The uri comes from the comment being replied to: it is always an at:// URI (issue #438)
      ...(reply ? { reply: reply as CommentRecord["reply"] } : {}),
    };
    // Optimistic UI (issue #283): the comment shows up right away, #uploadPending retries on the
    // next sync when the upload fails (e.g. while offline)
    this.comments = [entry, ...this.comments];
    this.#persistComments();
    const local = this.comments[0]!;
    if (this.session && feature.id > 0) {
      try {
        local.uri = await this.#createRemoteRecord(COMMENT_COLLECTION, {
          subject: entry.subject,
          text: entry.text,
          // The uri comes from listRecords: it is always an at:// URI (issue #438)
          ...(entry.reply ? { reply: entry.reply as CommentRecord["reply"] } : {}),
          createdAt: entry.createdAt,
        });
        this.#persistComments();
      } catch (error) {
        if (!this.#oauthSession) throw error;
      }
    }
    return entry;
  }

  async addRating(feature: OsmFeature, rating: number): Promise<LocalRatingEntry> {
    if (!this.session) throw new Error("Atmosphere is not configured");
    if (!Number.isInteger(rating) || rating < 0 || rating > MAX_RATING) throw new Error("Invalid rating");
    const subject = { type: feature.type, id: feature.id };
    const entry: LocalRatingEntry = {
      subject,
      rating,
      createdAt: new Date().toISOString(),
      label: feature.tags?.name,
    };
    // A subject holds a single rating: replacing a previous vote deletes its stale records,
    // otherwise removing the rating later would leave one behind (issue #553)
    const previous = this.ratings.filter((r) => sameElementRef(r.subject, subject));
    this.ratings = [entry, ...this.ratings.filter((r) => !previous.includes(r))];
    this.#persistRatings();
    for (const stale of previous) {
      if (stale.uri) await this.#deleteRecord(RATING_COLLECTION, stale.uri);
    }
    // Optimistic UI (issue #283): the rating applies right away, #uploadPending retries on the
    // next sync when the upload fails (e.g. while offline)
    const local = this.ratings[0]!;
    if (this.session && feature.id > 0) {
      try {
        local.uri = await this.#createLogbookRecord(RATING_COLLECTION, {
          subject: entry.subject,
          rating: entry.rating,
          createdAt: entry.createdAt,
        });
        this.#persistRatings();
      } catch (error) {
        if (!this.#oauthSession) throw error;
      }
    }
    return entry;
  }
}

/**
 * Deleting a bookmark list is undoable: the restore toast button and ctrl+z go through the undo
 * stack (issue #489). The record is written back at its previous uri, keeping list links stable.
 */
export class UndoableListDelete {
  constructor(private list: LocalListEntry) {}

  do(): void {
    void atproto.deleteList(this.list).catch(() => {});
  }

  undo(): void {
    void atproto.restoreList(this.list).catch(() => {});
  }
}

/**
 * Removing a bookmark from a list is undoable: the restore toast button and ctrl+z go through the
 * undo stack (issue #573). The item is written back at its position at the end of the list.
 */
export class UndoableListItemRemove {
  constructor(
    private list: LocalListEntry,
    private ref: OsmElementRef,
  ) {}

  do(): void {
    void atproto.removeListItem(this.list, this.ref).catch(() => {});
  }

  undo(): void {
    void atproto.restoreListItem(this.list, this.ref).catch(() => {});
  }
}

export const atproto = new AtProtoClient();
