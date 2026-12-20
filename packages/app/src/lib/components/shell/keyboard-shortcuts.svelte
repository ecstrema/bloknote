<script lang="ts">
  /**
   * The global keyboard shortcuts (issue #693): `?` opens this overview, `/` focuses the search
   * field of the place tree, Ctrl+K (or Ctrl+Shift+F) opens the search dialog and Ctrl+B toggles
   * the sidebar. The ctrl+shift+p and ctrl+l suggestions of the issue are reserved by the
   * browsers (print, address bar), so they are not used.
   */
  import { page } from "$app/state";
  import { useSidebar } from "#components/ui/sidebar/context.svelte.js";
  import { searchState } from "#components/shell/sidebar/search-state.svelte.js";
  import { shortcutsOpen } from "./shortcuts-state.svelte.js";
  import { focusSearchInput } from "./sidebar-search-focus.js";
  import KeyboardShortcutsDialog from "./keyboard-shortcuts-dialog.svelte";

  const sidebar = useSidebar();

  /** The search dialog and the tree search input only exist on the world (map) pages */
  const world = $derived(page.route?.id === "/world/[...slug]");

  function isTyping(target: EventTarget | null): boolean {
    return (
      target instanceof HTMLElement &&
      (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
    );
  }

  function onkeydown(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (world && (key === "k" || (key === "f" && event.shiftKey))) {
        event.preventDefault();
        searchState.optionsOpen = true;
      } else if (key === "b" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        sidebar.toggle();
      }
      return;
    }
    if (event.altKey || isTyping(event.target)) return;
    if (event.key === "?") {
      event.preventDefault();
      shortcutsOpen.open = !shortcutsOpen.open;
    } else if (event.key === "/" && world) {
      event.preventDefault();
      focusSearchInput();
    }
  }
</script>

<svelte:window {onkeydown} />
<KeyboardShortcutsDialog bind:open={shortcutsOpen.open} />