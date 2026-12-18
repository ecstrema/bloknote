<script lang="ts">
  import { Checkbox as CheckboxPrimitive } from "bits-ui";
  import { cn } from "#lib/utils.js";

  let {
    ref = $bindable(null),
    checked = $bindable(false),
    indeterminate = $bindable(false),
    class: className,
    ...restProps
  }: CheckboxPrimitive.RootProps = $props();
</script>

<CheckboxPrimitive.Root
  bind:ref
  bind:checked
  bind:indeterminate
  data-slot="checkbox"
  class={cn(
    "peer size-4 shrink-0 rounded-sm border border-input shadow-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary data-[state=indeterminate]:text-primary-foreground",
    className,
  )}
  {...restProps}
>
  {#snippet children({ checked, indeterminate })}
    <span
      class={`icon-[lucide--check] shrink-0 size-3.5 text-current transition-none ${indeterminate || !checked ? "opacity-0" : "opacity-100"}`}
      aria-hidden="true"
    ></span>
    <span
      class={`icon-[lucide--minus] shrink-0 size-3.5 text-current transition-none ${indeterminate ? "opacity-100" : "opacity-0"}`}
      aria-hidden="true"
    ></span>
  {/snippet}
</CheckboxPrimitive.Root>
