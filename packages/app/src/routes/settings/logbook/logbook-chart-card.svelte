<script lang="ts">
  import type { Snippet } from "svelte";
  import { cn } from "#lib/utils.js";

  let {
    title,
    action,
    /** Only the map is resizable vertically (issue #565): the charts keep their natural height */
    resizable = false,
    /** Full-width charts (activity, climber type) cannot expand: spanning the 2 columns is
     * already their expanded form (issue #770) */
    expandable = true,
    /** Told when the expand button toggles, so parents can react (e.g. finer grades, issue #760) */
    onexpand,
    children,
  }: {
    title: string;
    action?: Snippet;
    resizable?: boolean;
    expandable?: boolean;
    onexpand?: (expanded: boolean) => void;
    /** Receives the dragged height in px, or undefined at the natural size (issue #508) */
    children: Snippet<[number | undefined]>;
  } = $props();

  /** Vertical size dragged with the bottom handle (issue #508): undefined shows the natural height */
  let height = $state<number>();
  let body = $state<HTMLElement>();

  const MIN_HEIGHT = 120;
  const MAX_HEIGHT = 640;

  /** Expand button (issue #755): the chart grows to span the 2 grid columns at twice its height.
   * The body height is only imposed for the resizable map, which fills it exactly: the other
   * charts add their own chrome around the plot (legends, captions, year selects), so forcing
   * the box height made the content overflow it (issue #769) — they size themselves from the
   * `chartHeight` they receive and the card grows to the rendered content. */
  let expanded = $state(false);
  function toggleExpand() {
    expanded = !expanded;
    height = expanded ? Math.min(MAX_HEIGHT, (body?.offsetHeight ?? 200) * 2) : undefined;
    onexpand?.(expanded);
  }

  /** Bottom resize handle (issue #508): drag changes the height, double-click resets it */
  function resizeHandle(node: HTMLElement) {
    const down = (event: PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      node.setPointerCapture(event.pointerId);
      const startY = event.clientY;
      const start = body?.offsetHeight ?? 200;
      const move = (moveEvent: PointerEvent) => {
        height = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, start + (moveEvent.clientY - startY)));
      };
      const up = () => {
        node.removeEventListener("pointermove", move);
        node.removeEventListener("pointerup", up);
        node.removeEventListener("pointercancel", up);
      };
      node.addEventListener("pointermove", move);
      node.addEventListener("pointerup", up);
      node.addEventListener("pointercancel", up);
    };
    const dblclick = () => (height = undefined);
    node.addEventListener("pointerdown", down);
    node.addEventListener("dblclick", dblclick);
    return {
      destroy: () => {
        node.removeEventListener("pointerdown", down);
        node.removeEventListener("dblclick", dblclick);
      },
    };
  }
</script>

<section class={cn("flex min-w-0 flex-col gap-2 rounded-md border p-3.5", expanded && "lg:col-span-2")}>
  <div class="flex items-center justify-between gap-2">
    <h3 class="min-w-0 truncate text-sm font-semibold">{title}</h3>
    <div class="flex shrink-0 items-center gap-1">
      {@render action?.()}
      {#if expandable}
        <button
          type="button"
          class="rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          title={expanded ? "Collapse the chart" : "Expand the chart"}
          aria-label={expanded ? `Collapse ${title}` : `Expand ${title}`}
          aria-pressed={expanded}
          onclick={toggleExpand}
        >
          <span class="icon-[lucide--maximize-2] size-3.5" class:hidden={expanded}></span>
          <span class="icon-[lucide--minimize-2] size-3.5 hidden" class:hidden={!expanded}></span>
        </button>
      {/if}
    </div>
  </div>
  <div bind:this={body} style:height={resizable && height ? `${height}px` : undefined}>
    {@render children(height)}
  </div>
  <!-- Resizable down and up, map only (issue #565) -->
  {#if resizable}
    <div class="flex justify-center pt-1" use:resizeHandle>
      <div
        class="h-1.5 w-10 cursor-ns-resize rounded-full bg-muted-foreground/25 transition-colors hover:bg-muted-foreground/50"
        title="Drag to resize the map, double-click to reset"
      ></div>
    </div>
  {/if}
</section>
