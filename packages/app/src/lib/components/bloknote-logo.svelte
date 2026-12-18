<script lang="ts">
  import { cn } from "#lib/utils.js";

  const { class: className }: { class?: string } = $props();

  /**
   * Loaded on demand and inlined raw so the SVG is responsive and follows dark mode (#394). The
   * fixed width/height and the file title are stripped (#546): the SVG sizes to the container,
   * and the links holding it carry their own "back to the home page" label. The span must be
   * inline-block: in a plain (non-flex) link, like the top-bar one, an inline span ignores its
   * size classes and the svg's 100% sizes resolve against the whole header (#546).
   * The file lives in src, not static/: public assets cannot be imported from JavaScript.
   */
  const loadLogo = import.meta.glob<string>("./logo.svg", {
    query: "?raw",
    import: "default",
  })["./logo.svg"];

  let svg = $state<string>();
  if (loadLogo)
    loadLogo().then(
      (m) =>
        (svg = m
          .replace(/<\?xml[^?]*\?>\s*/, "")
          .replace(/\s+width="[^"]*"\s+height="[^"]*"/, "")
          .replace(/<title>.*?<\/title>\s*/, "")),
    );
</script>

<span class={cn("inline-block size-6 shrink-0 [&>svg]:size-full", className)} aria-hidden="true">
  {@html svg}
</span>

