/**
 * Fetches the published GitHub releases into `src/lib/data/changelog.json`, rendered by the
 * /changelog page (issue #691). Run by the deploy workflow before the site build; a failed local
 * run (no network) keeps the current file.
 */
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "../src/lib/data/changelog.json");
const PER_PAGE = 30;

interface Release {
  tag_name: string;
  name: string | null;
  published_at: string | null;
  body: string | null;
}

try {
  const res = await fetch("https://api.github.com/repos/ecstrema/bloknote/releases?per_page=30", {
    headers: {
      accept: "application/vnd.github+json",
      // Anonymous requests work, but the workflow passes its token to raise the rate limit
      ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
      "user-agent": "bloknote-changelog",
    },
  });
  if (!res.ok) throw new Error(`GitHub releases request failed (${res.status})`);
  const releases = (await res.json()) as Release[];
  const changelog = releases
    .filter((release) => release.published_at)
    .map((release) => ({
      tag: release.tag_name,
      name: release.name ?? release.tag_name,
      date: release.published_at!,
      body: release.body ?? "",
    }));
  writeFileSync(OUT, JSON.stringify(changelog, null, 2) + "\n");
  console.log(`Wrote ${changelog.length} releases to ${join("src/lib/data", "changelog.json")}`);
} catch (error) {
  console.warn("Could not fetch the GitHub releases:", error);
  if (!existsSync(OUT)) writeFileSync(OUT, "[]\n");
}