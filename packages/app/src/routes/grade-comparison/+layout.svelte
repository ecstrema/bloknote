<script lang="ts">
  import { page } from "$app/state";
  import { resolve } from "$app/paths";
  import type { Snippet } from "svelte";

  let { children }: { children: Snippet } = $props();

  const links = [
    {
      id: "route",
      label: "Route",
      href: resolve("grade-comparison/route"),
    },

    {
      id: "boulder",
      label: "Boulder",
      href: resolve("grade-comparison/boulder"),
    },

    {
      id: "ice",
      label: "Ice",
      href: resolve("grade-comparison/ice"),
    },

    {
      id: "aid",
      label: "Aid",
      href: resolve("grade-comparison/aid"),
    },

    {
      id: "danger",
      // @wc-context: The danger rating of a route (the YDS danger column, e.g. PG13)
      label: "Danger",
      href: resolve("grade-comparison/danger"),
    },

    {
      id: "alpinism",
      label: "Alpinism",
      href: resolve("grade-comparison/alpinism"),
    },

    {
      id: "via-ferrata",
      label: "Via ferrata",
      href: resolve("grade-comparison/via-ferrata"),
    },
  ];
</script>

<div class="flex w-full flex-col gap-4">
  <nav class="inline-flex max-w-full items-center overflow-x-auto rounded-lg bg-muted p-[3px] text-muted-foreground">
    {#each links as link}
      {@const isActive = page.url.pathname.includes(`/grade-comparison/${link.id}`)}
      <a
        href={link.href}
        class="shrink-0 gap-1.5 rounded-md border border-transparent px-3 py-1.5 text-sm font-medium transition-all {isActive
          ? 'bg-background text-foreground shadow-sm dark:bg-input/30'
          : 'text-foreground/60 hover:text-foreground dark:text-muted-foreground dark:hover:text-foreground'}"
      >
        {link.label}
      </a>
    {/each}
  </nav>

  <div class="w-full">
    {@render children()}
  </div>
</div>
