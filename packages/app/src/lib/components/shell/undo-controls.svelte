<script lang="ts">
  import { fly } from "svelte/transition";
  import { getAppState } from "#lib/data/app-state.js";
  import { Button } from "#components/ui/button/index.js";

  const appState = getAppState();

  function isEditableTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable;
  }

  function onKeydown(event: KeyboardEvent) {
    // The undo stack also holds non-OSM undoables (e.g. bookmark list deletions, issue #489), so
    // the keyboard shortcuts work without an OSM login too: when there is nothing to undo the
    // keys are not swallowed anyway
    // Several instances (the image viewer has its own, issue #725) must undo only once
    if (event.defaultPrevented || isEditableTarget(event.target)) return;
    const mod = event.metaKey || event.ctrlKey;
    if (!mod || event.altKey) return;

    const key = event.key.toLowerCase();
    if (key === "z" && !event.shiftKey) {
      if (!appState.undoStack.canUndo) return;
      event.preventDefault();
      appState.undoStack.undo();
    } else if ((key === "z" && event.shiftKey) || (key === "y" && !event.shiftKey)) {
      if (!appState.undoStack.canRedo) return;
      event.preventDefault();
      appState.undoStack.redo();
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if appState.undoStack.canUndo || appState.undoStack.canRedo}
  <div class="flex items-center gap-1">
    <Button
      variant="ghost"
      size="icon-sm"
      disabled={!appState.undoStack.canUndo}
      onclick={() => appState.undoStack.undo()}
      aria-label="Undo"
      title="Undo (Ctrl+Z)"
    >
      <span class="icon-[lucide--undo-2] shrink-0 size-4"></span>
    </Button>
    {#if appState.undoStack.canRedo}
      <!-- The redo button only exists while a redo is actually available (issue #496), and slides
           in so users notice the undo controls changed (issue #679) -->
      <div class="flex items-center" transition:fly={{ x: 16, duration: 150 }}>
        <Button
          variant="ghost"
          size="icon-sm"
          onclick={() => appState.undoStack.redo()}
          aria-label="Redo"
          title="Redo (Ctrl+Shift+Z)"
        >
          <span class="icon-[lucide--redo-2] shrink-0 size-4"></span>
        </Button>
      </div>
    {/if}
  </div>
{/if}
