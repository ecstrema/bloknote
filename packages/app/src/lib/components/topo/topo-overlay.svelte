<script lang="ts">
  import type { RouteOverlayPath } from "./topo-helpers.js";

  const {
    ratio,
    paths,
    compact = false,
    onpathclick,
    onpathenter,
    onpathleave,
    highlightedSlug,
  }: {
    ratio: number;
    paths: RouteOverlayPath[];
    compact?: boolean;
    /** Navigates to the route page of a clicked path, keeping the viewer open (issue #167) */
    onpathclick?: (slug: string) => void;
    onpathenter?: (slug: string) => void;
    onpathleave?: () => void;
    highlightedSlug?: string;
  } = $props();

  const h = $derived(1 / ratio);
</script>

{#if paths.length > 0}
  <svg viewBox="0 0 1 {h}" class="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
    {#each paths as routePath (routePath.slug)}
      {@const points = routePath.points}
      {@const strokeColor = routePath.color ?? (routePath.active ? "#e5484d" : "#2563eb")}
      {@const highlighted = highlightedSlug === routePath.slug}
      <!-- The route of the open page is highlighted by default (issue #746), until another route
           is hovered: the hovered one takes the highlight instead -->
      {@const emphasized = highlighted || (!highlightedSlug && routePath.active)}
      {@const opacity = highlighted ? 1 : highlightedSlug ? 0.25 : routePath.active ? 1 : 0.85}
      {#if points.length > 0}
        <g {opacity}>
          {#each points.slice(1) as point, index (`${index}-${point.x}-${point.y}`)}
            {@const previous = points[index]!}
            <line
              x1={previous.x}
              y1={previous.y * h}
              x2={point.x}
              y2={point.y * h}
              stroke="white"
              stroke-width={compact ? 0.013 : emphasized ? 0.012 : 0.0065}
              stroke-dasharray={previous.dottedAfter ? "0.018 0.012" : undefined}
            />
            <line
              x1={previous.x}
              y1={previous.y * h}
              x2={point.x}
              y2={point.y * h}
              stroke={emphasized ? "#facc15" : strokeColor}
              stroke-width={compact ? 0.007 : emphasized ? 0.006 : 0.0032}
              stroke-dasharray={previous.dottedAfter ? "0.018 0.012" : undefined}
            />
          {/each}

          {#if onpathclick || onpathenter || onpathleave}
            <!-- Transparent hit line on top of the path: clicking it navigates to the route
                 in the background while the image viewer stays open (issue #167) -->
            {#each points.slice(1) as point, index (`${index}-hit-${point.x}-${point.y}`)}
              {@const previous = points[index]!}
              <line
                x1={previous.x}
                y1={previous.y * h}
                x2={point.x}
                y2={point.y * h}
                stroke="transparent"
                stroke-width={0.03}
                style="pointer-events: stroke; cursor: pointer;"
                role="button"
                tabindex="-1"
                aria-label="Open {routePath.label || "route"}"
                onkeydown={(e) => (e.key === "Enter" || e.key === " ") && onpathclick?.(routePath.slug)}
                onclick={() => onpathclick?.(routePath.slug)}
                onmouseenter={() => onpathenter?.(routePath.slug)}
                onmouseleave={() => onpathleave?.()}
              />
            {/each}
          {/if}

          <!-- Plain points: the markers are not displayed (issue #725) -->
          {#each points as point, index (`${index}-${point.x}-${point.y}`)}
            <circle
              cx={point.x}
              cy={point.y * h}
              r={compact ? 0.011 : 0.008}
              fill={strokeColor}
              stroke="white"
              stroke-width={compact ? 0.005 : 0.004}
            />
          {/each}
        </g>
      {/if}
    {/each}
  </svg>
{/if}
