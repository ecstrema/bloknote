import { resolve } from "$app/paths";

const API_URL = "https://commons.wikimedia.org/w/api.php";
const REST_URL = "https://commons.wikimedia.org/w/rest.php";
const TOKEN_STORAGE_KEY = "bloknote:commons-token";
const FLOW_STORAGE_KEY = "bloknote:commons-oauth";
/** Pending sign-in flows expire after this long (state + PKCE verifier are short-lived). Generous
 * because Wikimedia logins with two-factor authentication or account creation can take a while. */
const FLOW_MAX_AGE_MS = 60 * 60_000;

/**
 * Wikimedia OAuth 2.0 flow with PKCE, mirroring the requests of the reference implementation
 * m3api-oauth2 (https://gitlab.wikimedia.org/repos/m3api/m3api-oauth2): notably, `redirect_uri` is
 * NOT sent — MediaWiki defaults it to the callback registered for the "Bloknote" consumer on
 * meta.wikimedia.org (`https://ecstrema.github.io/bloknote/commons-oauth`), and sending it
 * explicitly trips the client validation with "Client authentication failed" (issue #244). The
 * client is public ("Client is confidential: No"), so no client_secret is used.
 *
 * The pending flow (state + PKCE verifier) is stored in localStorage rather than sessionStorage:
 * sessionStorage does not reliably survive the round trip through the Wikimedia login domains
 * (storage partitioning drops it, breaking the callback with "sign-in session expired").
 *
 * MediaWiki consumers have a single, exactly matched callback URL (the callback_is_prefix option
 * only allows paths under it, so one consumer can never cover both github.io and localhost).
 * Local development therefore uses a separate "Bloknote dev" consumer whose callback is
 * `http://localhost:5173/bloknote/commons-oauth`. Its client id is inlined as the dev default
 * below (a public client id is not a secret); VITE_COMMONS_CLIENT_ID can override it.
 */
const CLIENT_ID =
  import.meta.env.VITE_COMMONS_CLIENT_ID ??
  (import.meta.env.DEV ? "d711adf7aa90195b93a71f0215542868" : "67effad02802bd5b2e41470a0fdf3e3c");

type CommonsToken = { access_token: string; expires_at: number };

type CommonsFlow = { state: string; verifier: string; returnTo: string; createdAt: number };

function randomValue() {
  return crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: "base64url", omitPadding: true });
}

function readToken(): CommonsToken | undefined {
  const raw = sessionStorage.getItem(TOKEN_STORAGE_KEY);
  if (!raw) return;
  try {
    const token = JSON.parse(raw) as CommonsToken;
    if (token.expires_at <= Date.now() + 30_000) {
      sessionStorage.removeItem(TOKEN_STORAGE_KEY);
      return;
    }
    return token;
  } catch {
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export function getCommonsAccessToken() {
  return readToken()?.access_token;
}

export function logoutCommons() {
  sessionStorage.removeItem(TOKEN_STORAGE_KEY);
}

function writeFlow(flow: CommonsFlow) {
  localStorage.setItem(FLOW_STORAGE_KEY, JSON.stringify(flow));
}

/** The flow is only dropped once the sign-in has fully succeeded (or expired), so a transient
 * failure in the callback page (offline, reload…) can be retried with the same state + verifier */
function clearFlow() {
  localStorage.removeItem(FLOW_STORAGE_KEY);
}

/** Reads the pending sign-in flow, when it exists and has not expired */
function readFlow(): CommonsFlow | undefined {
  const raw = localStorage.getItem(FLOW_STORAGE_KEY);
  if (!raw) return;
  try {
    const flow = JSON.parse(raw) as CommonsFlow;
    if (Date.now() - flow.createdAt <= FLOW_MAX_AGE_MS) return flow;
  } catch {
    // Corrupted flow: drop it
  }
  clearFlow();
  return;
}

export async function startCommonsLogin() {
  if (!CLIENT_ID) throw new Error("Wikimedia upload is not configured for this deployment.");

  const verifier = randomValue();
  const challengeBytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = new Uint8Array(challengeBytes).toBase64({ alphabet: "base64url", omitPadding: true });
  const state = randomValue();

  writeFlow({ state, verifier, returnTo: window.location.href, createdAt: Date.now() });

  const authorization = new URL(`${REST_URL}/oauth2/authorize`);
  authorization.search = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  window.location.assign(authorization);
}

export async function completeCommonsLogin(search: string): Promise<string> {
  const params = new URLSearchParams(search);
  const oauthError = params.get("error_description") ?? params.get("error");
  if (oauthError) {
    clearFlow();
    throw new Error(`Wikimedia sign-in failed: ${oauthError}`);
  }

  const flow = readFlow();
  if (!flow) throw new Error("The Wikimedia sign-in session expired. Please try again.");

  const { state, verifier, returnTo } = flow;
  if (!params.get("code") || params.get("state") !== state) {
    throw new Error("Wikimedia sign-in could not be verified. Please try again.");
  }

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: CLIENT_ID,
    code: params.get("code")!,
    code_verifier: verifier,
  });
  const response = await fetch(`${REST_URL}/oauth2/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const result = (await response.json()) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
    message?: string;
  };
  if (!response.ok || !result.access_token) {
    throw new Error(
      [result.error_description, result.message, result.error].find((message) => !!message) ??
        "Wikimedia did not return an access token.",
    );
  }

  sessionStorage.setItem(
    TOKEN_STORAGE_KEY,
    JSON.stringify({ access_token: result.access_token, expires_at: Date.now() + (result.expires_in ?? 3600) * 1000 }),
  );
  clearFlow();
  const returnUrl = new URL(returnTo, window.location.origin);
  return returnUrl.origin === window.location.origin ? returnUrl.toString() : resolve("/");
}

export async function getCommonsUsername(accessToken: string) {
  const response = await fetch(`${REST_URL}/oauth2/resource/profile`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  // Only an explicit rejection invalidates the session: a network failure (offline) must not log
  // the user out, the token may still be valid once the connection is back
  if (response.status === 401) throw new CommonsApiError("Your Wikimedia session expired.", "session", 401);
  if (!response.ok) throw await parseCommonsResponse(response);
  const profile = (await response.json()) as { username?: string };
  return profile.username;
}

/** An error returned by the Wikimedia API, with its machine-readable code when known (issue #271) */
export class CommonsApiError extends Error {
  constructor(
    message: string,
    /** MediaWiki error code (`permissiondenied`…), an HTTP status, or a short tag */
    readonly code: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

/**
 * Parses a Wikimedia API response into a {@link CommonsApiError}. Some errors are JSON payloads
 * with an `error.code`/`error.info`, but CORS-relevant rejections are plain text with a non-JSON
 * status, which used to crash the JSON parsing and show a cryptic message (issue #271).
 */
export async function parseCommonsResponse(response: Response): Promise<CommonsApiError> {
  const text = await response.text().catch(() => "");
  let code = String(response.status);
  let message = "";
  try {
    const data = JSON.parse(text) as { error?: { code?: string; info?: string }; message?: string };
    code = data.error?.code ?? code;
    message = data.error?.info ?? data.message ?? "";
  } catch {
    message = text.trim();
  }
  if (response.status === 401) return new CommonsApiError(message || "Your Wikimedia session expired.", "session", 401);
  return new CommonsApiError(message || `The Wikimedia request failed (HTTP ${response.status}).`, code, response.status);
}

/** Plain-language explanation of an upload or sign-in failure, for the error dialog (issue #271) */
export function explainCommonsError(error: unknown): { title: string; description: string; details?: string } {
  const details = error instanceof Error ? error.message : String(error);
  const code = error instanceof CommonsApiError ? error.code : "";
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return {
      title: "You are offline",
      description:
        "Uploading to Wikimedia Commons needs a connection. The rest of Bloknote keeps working offline: try again once you are back online.",
      details,
    };
  }
  if (code === "session" || details.includes("Jwt")) {
    return {
      title: "Wikimedia session expired",
      description: "Sign in to Wikimedia Commons again and retry the upload.",
      details,
    };
  }
  if (code === "permissiondenied" || details.includes("not allowed to execute")) {
    return {
      title: "Wikimedia refused the upload",
      description:
        "Your Wikimedia account was accepted, but the Bloknote app does not have the permission to upload files on its behalf. The OAuth consumer of this deployment needs the upload grant on meta.wikimedia.org: update it, then sign in here again.",
      details,
    };
  }
  if (code === "fileexists-no-change" || code === "duplicate" || details.includes("duplicate")) {
    return {
      title: "The file already exists",
      description: "Wikimedia Commons already holds a file with this content or filename. Pick another filename.",
      details,
    };
  }
  return {
    title: "The upload failed",
    description: "Wikimedia Commons rejected or could not process the upload. Retry, and check the file if it persists.",
    details,
  };
}

export async function uploadCommonsFile(
  accessToken: string,
  file: File,
  metadata: { filename: string; description: string; source?: string; author?: string; license: string },
) {
  const headers = { Authorization: `Bearer ${accessToken}` };
  const tokenUrl = new URL(API_URL);
  tokenUrl.search = new URLSearchParams({
    action: "query",
    meta: "tokens",
    format: "json",
    // `crossorigin=` (empty value) is required for authenticated CORS requests using OAuth bearer
    // tokens (MediaWiki 1.44+, https://www.mediawiki.org/wiki/API:Cross-site_requests). It works
    // because the bearer token makes the session provider the OAuth2 one, which is CSRF-safe:
    // Wikimedia central cookie sessions are not, and the previous `origin=*` is worse still —
    // ApiMain strips all user credentials for anonymous CORS, so no token was ever returned
    // (issue #271).
    crossorigin: "",
  }).toString();
  const tokenResponse = await fetch(tokenUrl, { headers });
  if (!tokenResponse.ok) throw await parseCommonsResponse(tokenResponse);
  const tokenData = (await tokenResponse.json().catch(() => undefined)) as {
    query?: { tokens?: { csrftoken?: string } };
    error?: { code?: string; info?: string };
  };
  const csrfToken = tokenData?.query?.tokens?.csrftoken;
  if (!csrfToken) {
    throw new CommonsApiError(
      tokenData?.error?.info ?? "Wikimedia did not return an upload token.",
      tokenData?.error?.code ?? "notoken",
    );
  }

  const form = new FormData();
  form.set("action", "upload");
  form.set("format", "json");
  form.set("filename", metadata.filename);
  form.set("comment", "Uploaded from Bloknote");
  form.set(
    "text",
    [
      "{{Information",
      `|description=${escapeTemplateValue(metadata.description)}`,
      `|source=${escapeTemplateValue(metadata.source || "Own work")}`,
      `|author=${escapeTemplateValue(metadata.author || "Unknown author")}`,
      `|date=${new Date().toISOString().slice(0, 10)}`,
      "}}",
      `{{${metadata.license}}}`,
    ].join("\n"),
  );
  form.set("token", csrfToken);
  form.set("file", file, metadata.filename);

  const response = await fetch(`${API_URL}?crossorigin=`, { method: "POST", headers, body: form });
  if (!response.ok) throw await parseCommonsResponse(response);
  const data = (await response.json().catch(() => undefined)) as {
    upload?: { result?: string; filename?: string; warnings?: Record<string, string> };
    error?: { info?: string };
  };
  if (data?.error) throw new CommonsApiError(data.error.info ?? "The Wikimedia upload failed.", "upload");
  if (data?.upload?.result !== "Success" || !data.upload.filename) {
    const warning = Object.values(data.upload?.warnings ?? {})[0];
    throw new CommonsApiError(warning ?? "Wikimedia did not confirm the upload.", "upload");
  }
  return `File:${data.upload.filename}`;
}

function escapeTemplateValue(value: string) {
  return value.replaceAll("\r", " ").replaceAll("\n", " ").replaceAll("|", "{{!}}").replaceAll("}", "&#125;");
}
