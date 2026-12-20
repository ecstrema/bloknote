<script lang="ts">
  import * as Dialog from "#components/ui/dialog/index.js";
  import { shortcutsOpen } from "./shortcuts-state.svelte.js";

  let { open = $bindable(false) }: { open?: boolean } = $props();

  /** The modifiers are shown as Ctrl: the handler accepts the command key as well */
  const SHORTCUTS: [string, string][] = [
    ["?", "Show or hide this overview"],
    ["/", "Focus the search field of the place tree"],
    ["Ctrl K", "Open the search dialog"],
    ["Ctrl Shift F", "Open the search dialog"],
    ["Ctrl B", "Show or hide the sidebar"],
    ["Esc", "Close a dialog"],
  ];
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="sm:max-w-md">
    <Dialog.Header>
      <Dialog.Title>Keyboard shortcuts</Dialog.Title>
      <Dialog.Description>
        The shortcuts work everywhere in the app, except while typing in a field. On a Mac, use the
        command key instead of Ctrl.
      </Dialog.Description>
    </Dialog.Header>
    <dl class="text-sm">
      {#each SHORTCUTS as [key, label] (key)}
        <div class="flex items-center justify-between gap-4 py-1.5">
          <dt class="text-muted-foreground">{label}</dt>
          <dd>
            <kbd class="rounded-sm border bg-muted px-1.5 py-0.5 font-mono text-xs whitespace-nowrap">{key}</kbd>
          </dd>
        </div>
      {/each}
    </dl>
  </Dialog.Content>
</Dialog.Root>