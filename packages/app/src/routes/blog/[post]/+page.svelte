<script lang="ts">
  import { pageTitle } from "#lib/page-title.js";
  import { formatBlogDate } from "#lib/data/blog.js";
  import type { PageProps } from "./$types";

  let { data }: PageProps = $props();

  // The posts are compiled by mdsvex from the .mdx files next to this route: the glob lives in the
  // route so the post components stay out of every other chunk. Prerendering renders them on the
  // server, so the full post content is in the static HTML.
  const posts = import.meta.glob<{ default: import("svelte").Component }>("../content/*.mdx", {
    eager: true,
  });
  // The slug is validated by the load of this route, so the glob entry always exists
  const Post = $derived(posts[`../content/${data.post.slug}.mdx`]!.default);
</script>

<svelte:head>
  <title>{pageTitle(`${data.post.title} | Bloknote`)}</title>
  <meta name="description" content={data.post.description} />
</svelte:head>

<!-- min-w-0: a long code line scrolls inside its block instead of widening the page on small screens (issue #735) -->
<article class="prose prose-sm dark:prose-invert mx-auto w-full min-w-0 max-w-3xl">
  <h1>{data.post.title}</h1>
  <p class="text-muted-foreground">{formatBlogDate(data.post.date)}</p>
  <Post />
</article>
