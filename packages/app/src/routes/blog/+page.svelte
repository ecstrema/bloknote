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
  </p>
  <ul class="flex flex-col gap-4">
    {#each BLOG_POSTS as post (post.slug)}
      <!-- The whole item is clickable (issue #743): only the date sits outside the link so it stays -->
      <!-- muted, everything inside the link ignores the underline. -->
      <li class="relative flex flex-col">
        <a
          class="after:absolute after:inset-0 rounded font-semibold no-underline hover:text-primary"
          href={resolve("/blog/[post]", { post: post.slug })}
        >
          {post.title}
        </a>
        <span class="text-sm text-muted-foreground">{formatBlogDate(post.date)}</span>
        <p class="mt-0">{post.description}</p>
      </li>
    {/each}
  </ul>
</main>
