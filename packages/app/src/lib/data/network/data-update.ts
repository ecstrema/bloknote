import { dev } from "$app/env";
import { apiUrl } from "./api-url.js";

export interface DataUpdate {
  version: string;
  date?: string;
  bytes?: number;
  /** Size of the streamed NDJSON dataset, the one actually downloaded when published (issue #705) */
  ndjsonBytes?: number;
}

/**
 * The dataset version to record in the local database marker, derived from data-version.json. The
 * published version is only the generation date: in dev the dataset is regenerated several times
 * a day, so the version is qualified with the generation time, otherwise same-day rebuilds would
 * go unnoticed and the dev app would keep its stale dataset until the next day.
 */
export function datasetVersion(data: { version: number; date?: string }): string {
  const version = String(data.version);
  if (dev && data.date) {
    const time = /T(\d{2}:\d{2}:\d{2})/.exec(data.date);
    if (time) return `${version}-${time[1]!.replaceAll(":", "")}`;
  }
  return version;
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
    return version
      ? { version: datasetVersion({ version, date }), date, bytes, ndjsonBytes: ndjson_bytes }
      : undefined;
  } catch {
    return undefined;
  }
}
