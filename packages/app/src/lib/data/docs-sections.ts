/** The documentation pages (issue #388): markdown files in src/routes/docs/content, rendered by docs/[section] */
export const DOC_SECTIONS = [
  { id: "how-it-works", title: "How Bloknote works", audience: "user" },
  { id: "offline-data", title: "Offline data & static builds", audience: "technical" },
  { id: "osm", title: "OpenStreetMap integration", audience: "technical" },
  { id: "wikimedia", title: "Wikimedia Commons", audience: "technical" },
  { id: "lexicons", title: "Atmosphere lexicons", audience: "technical" },
] as const;

export type DocSection = (typeof DOC_SECTIONS)[number];
export type DocSectionId = DocSection["id"];

const files = import.meta.glob<string>("../../routes/docs/content/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});

export function docMarkdown(id: DocSectionId): string {
  return files[`../../routes/docs/content/${id}.md`] ?? "";
}