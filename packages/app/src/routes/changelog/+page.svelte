<script lang="ts">
  import { marked } from "marked";
  import { pageTitle } from "#lib/page-title.js";
  import { releases } from "#lib/data/changelog.js";

  // The markdown comes from our own release notes, not user input
  const rendered = new Map(
    releases.map((release) => [release.tag, marked.parse(release.body, { async: false }) as string]),
  );
</script>

<svelte:head>
  <title>{pageTitle("Changelog | Bloknote")}</title>
</svelte:head>

<main class="prose prose-sm dark:prose-invert max-w-none">
  <h1>Changelog</h1>
  {#if releases.length === 0}
    <p>
      The releases and their notes are listed on
      <a href="https://github.com/ecstrema/bloknote/releases" target="_blank" rel="noreferrer">GitHub</a>.
    </p>
  {:else}
    {#each releases as release (release.tag)}
      <section>
        <h2>
          <a href="https://github.com/ecstrema/bloknote/releases/tag/{release.tag}" target="_blank" rel="noreferrer">
            {release.name}
          </a>
        </h2>
        <p class="text-muted-foreground">
          {new Date(release.date).toLocaleDateString("en", { day: "numeric", month: "long", year: "numeric" })}
        </p>
        {@html rendered.get(release.tag)}
      </section>
    {/each}
  {/if}
</main>