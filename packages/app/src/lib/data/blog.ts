/**
 * The blog (issue: "add a blog for 1.0"): mdsvex posts in src/routes/blog/content, listed by
 * blog/+page.svelte and rendered by blog/[post]. Unlike the docs, the blog is online-only: the
 * service worker never caches it, and the sidebar entry greys out while offline.
 *
 * The metadata lives here — the single source of truth for the sidebar, the listing page and the
 * prerendered entries — while the content is the matching .mdx file next to the routes. Keeping
 * the metadata out of a glob import keeps the post components out of the shell bundle.
 */
export interface BlogPostMeta {
  slug: string;
  title: string;
  /** ISO date (YYYY-MM-DD), shown in the listing and on the post */
  date: string;
  description: string;
}

export const BLOG_POSTS: BlogPostMeta[] = [
  {
    slug: "autoindenting-treeview",
    title: "The Auto-indenting treeview",
    date: "2026-12-18",
    description:
      "The places treeview indents every level of the hierarchy by 15px. When you navigate deep, the sidebar shifts the whole tree left so the deepest rows keep their space — here is how it works, with interactive demos.",
  },
];

export function blogPostMeta(slug: string): BlogPostMeta | undefined {
  return BLOG_POSTS.find((post) => post.slug === slug);
}

/** The post date, formatted for display (the blog is English-only and not localized) */
export function formatBlogDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}
