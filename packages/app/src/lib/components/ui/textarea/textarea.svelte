<script lang="ts">
  import type { HTMLTextareaAttributes } from "svelte/elements";
  import { cn, type WithElementRef } from "#lib/utils.js";

  type Props = WithElementRef<HTMLTextareaAttributes>;

  let {
    ref = $bindable(null),
    value = $bindable(),
    class: className,
    "data-slot": dataSlot = "textarea",
    ...restProps
  }: Props = $props();
</script>

<textarea
  bind:this={ref}
  data-slot={dataSlot}
  class={cn(
    "ui-textarea",
    className,
  )}
  bind:value
  {...restProps}></textarea>
