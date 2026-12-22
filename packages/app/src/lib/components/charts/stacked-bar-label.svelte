<script lang="ts">
  /**
   * Inline label of a stacked-bar segment (issue #778), shared by the logbook "climber type"
   * chart and the about "storage" chart: the value alone when the segment is narrow, and the
   * type in front of it when the segment is wide enough to fit both.
   */
  let { x, y, width, label, value }: { x: number; y: number; width: number; label: string; value: string } = $props();

  /** Minimum segment width that fits the value alone, then the "Type · value" label */
  const VALUE_MIN_WIDTH = 40;
  const TYPE_MIN_WIDTH = 76;
</script>

{#if width >= VALUE_MIN_WIDTH}
  <text
    {x}
    {y}
    text-anchor="middle"
    dominant-baseline="central"
    font-size="10"
    fill="white"
    style="paint-order:stroke;stroke:rgb(0 0 0 / 0.35);stroke-width:2px"
  >
    {#if width >= TYPE_MIN_WIDTH}{label} · {/if}{value}
  </text>
{/if}
