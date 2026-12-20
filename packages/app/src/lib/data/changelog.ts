/**
 * The published GitHub releases, fetched from the API at deploy time by
 * `scripts/fetch-changelog.ts` and rendered by the /changelog page (issue #691). The generated
 * file is not committed: on a fresh checkout the list is empty and the page links to GitHub.
 */

export interface ChangelogRelease {
  tag: string;
  name: string;
  date: string;
  body: string;
}

const modules = import.meta.glob<{ default: ChangelogRelease[] }>("./changelog.json", { eager: true });
export const releases: ChangelogRelease[] = modules["./changelog.json"]?.default ?? [];