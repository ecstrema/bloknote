<script lang="ts">
  import { resolve } from "$app/paths";
  import { BLOG_POSTS, formatBlogDate } from "#lib/data/blog.js";
  import { pageTitle } from "#lib/page-title.js";
</script>

<svelte:head>
  <title>{pageTitle("Blog | Bloknote")}</title>
</svelte:head>

<main class="prose prose-sm dark:prose-invert mx-auto max-w-3xl">
  <h1>Blog</h1>
  <p>
    News from the Bloknote development: new features, how they work, and what is coming next.
    Looking for the app itself? The <a href={resolve("/docs")}>docs</a> cover how everything works.
  </p>
  <ul>
    {#each BLOG_POSTS as post (post.slug)}
      <li>
        <a class="font-semibold no-underline" href={resolve("/blog/[post]", { post: post.slug })}>
          {post.title}
        </a>
        <span class="text-sm text-muted-foreground">{formatBlogDate(post.date)}</span>
        <p>{post.description}</p>
      </li>
    {/each}
  </ul>
</main>
