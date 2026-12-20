import { apiUrl } from "./api-url.js";

export interface DataUpdate {
  version: string;
  date?: string;
  bytes?: number;
  /** Size of the streamed NDJSON dataset, the one actually downloaded when published (issue #705) */
  ndjsonBytes?: number;
}

/**
 * Fetches the published dataset version, or undefined when it cannot be reached (offline, server
 * error). Shared by the update banner in the root layout and the "Update data" action of the
 * logbook's unplaced-ticks bucket.
 */
export async function fetchLatestDataUpdate(): Promise<DataUpdate | undefined> {
  if (!navigator.onLine) return undefined;
  try {
    const response = await fetch(apiUrl("", "data-version.json"), { cache: "no-store" });
    if (!response.ok) return undefined;
    const { version, date, bytes, ndjson_bytes } = (await response.json()) as {
      version: number;
      date?: string;
      bytes?: number;
      ndjson_bytes?: number;
    };
    return version ? { version: String(version), date, bytes, ndjsonBytes: ndjson_bytes } : undefined;
  } catch {
    return undefined;
  }
}
