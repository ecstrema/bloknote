import { existsSync } from "fs";
import { mkdir, readFile, rename, writeFile } from "fs/promises";
import { request } from "https";
import { dirname } from "path";
import { USER_AGENT } from "@bloknote/reverse-geocoding-data";
import { tryOverpassInstances } from "@bloknote/common";

const GLOBAL_RETRIES = 10;
const GLOBAL_RETRY_DELAY = 60_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * POSTs the query with `https` rather than `fetch`: `fetch` gives up when the response headers
 * take more than 5 minutes, and Overpass sends them only when the query is done.
 */
function postOverpass(
  query: string,
  {
    validateResponse,
    onInstanceUsed,
    overpassCh = true,
  }: {
    validateResponse?: (data: any) => void;
    onInstanceUsed?: (instance: string) => void;
    overpassCh?: boolean;
  } = {},
): Promise<string> {
  return tryOverpassInstances(
    async (endpoint) => {
      const body = await postOverpassToEndpoint(query, endpoint);
      const data = JSON.parse(body);
      if (!Array.isArray(data.elements) || data.remark?.toLowerCase().includes("error")) {
        throw new Error(data.remark || "Overpass returned an invalid response");
      }
      validateResponse?.(data);
      return body;
    },
    { onInstanceUsed, overpassCh },
  );
}

function postOverpassToEndpoint(query: string, endpoint: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request(
      endpoint,
      {
        method: "POST",
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/json",
          "Content-Type": "text/plain; charset=utf-8",
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          if (res.statusCode === 200) resolve(body);
          else reject(new Error(`${res.statusCode} ${res.statusMessage}: ${body.slice(0, 500)}`));
        });
      },
    );
    req.on("error", reject);
    req.end(query);
  });
}

/**
 * Runs one Overpass query, retrying up to `GLOBAL_RETRIES` times with `GLOBAL_RETRY_DELAY`
 * between attempts. Returns the parsed JSON of a valid response.
 */
export async function postOverpassWithRetries(
  query: string,
  {
    subject,
    onRetry,
    onInstanceUsed,
    overpassCh = true,
  }: {
    subject: string;
    onRetry?: (error: string) => void;
    onInstanceUsed?: (instance: string) => void;
    overpassCh?: boolean;
  } = {
    subject: "Overpass data",
  },
): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await postOverpass(query, {
        validateResponse: (result) => {
          if (result.remark) {
            throw new Error(`Overpass returned an incomplete result: ${result.remark}`);
          }
        },
        onInstanceUsed,
        overpassCh,
      });
      return JSON.parse(response);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (attempt >= GLOBAL_RETRIES) throw new Error(`Failed to download ${subject}: ${message}`);
      const warning = `Overpass failed (${message.slice(0, 300)}), retrying in ${GLOBAL_RETRY_DELAY / 1000} s (${GLOBAL_RETRIES - attempt} tries left)`;
      console.warn(warning);
      onRetry?.(warning);
      await sleep(GLOBAL_RETRY_DELAY);
    }
  }
}

/**
 * Downloads and caches one Overpass result, keeping any existing cache unless `force` is set.
 * `filter` drops the downloaded elements whose tags it rejects before the cache is written
 * (issue #421): the queries stay regex-free and the filtering happens locally instead.
 */
export async function downloadOverpassData(
  query: string,
  outputFilePath: string,
  {
    force = false,
    onRetry,
    overpassCh = true,
    subject,
    filter,
  }: {
    force?: boolean;
    onRetry?: (error: string) => void;
    overpassCh?: boolean;
    subject: string;
    filter?: (tags: Record<string, string>) => boolean;
  },
): Promise<string> {
  if (!force && existsSync(outputFilePath)) {
    try {
      const cached = JSON.parse(await readFile(outputFilePath, "utf8"));
      if (Array.isArray(cached.elements)) {
        console.log(`Using cached ${subject} from ${outputFilePath}`);
        return outputFilePath;
      }
    } catch {
      // Truncated or corrupted cache (e.g. cancelled CI job): fall through to a fresh download.
    }
    console.warn(`Invalid ${subject} cache at ${outputFilePath}: downloading a fresh copy`);
  }

  const data = await postOverpassWithRetries(query, {
    subject,
    onRetry,
    overpassCh,
    onInstanceUsed: (instance) => console.log(`Downloading ${subject} in one Overpass query from ${instance}...`),
  });
  if (filter) {
    const before = data.elements.length;
    data.elements = (data.elements as { tags?: Record<string, string> }[]).filter((el) => filter(el.tags ?? {}));
    console.log(`Filtered ${subject}: keeping ${data.elements.length} of ${before} elements`);
  }

  await mkdir(dirname(outputFilePath), { recursive: true });
  const temporaryPath = `${outputFilePath}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(data));
  await rename(temporaryPath, outputFilePath);
  console.log(`Saved ${data.elements.length} elements to ${outputFilePath}`);
  return outputFilePath;
}

