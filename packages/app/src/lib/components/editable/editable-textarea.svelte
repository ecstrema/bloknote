<script lang="ts">
  import { cn } from "#lib/utils.js";
  import type { HTMLTextareaAttributes } from "svelte/elements";
  import EditableTooltip from "./editable-tooltip.svelte";
  import { getAppState } from "#lib/data/app-state.js";

  const appState = getAppState();

  let {
    value = $bindable(),
    class: className,
    singleLine = false,
    onfocus,
    onblur,
    onkeydown,
    onpaste,
    oninput,
    ...props
  }: HTMLTextareaAttributes & {
    /**
     * Keep the value on a single line: Enter commits the edit, and line breaks are removed when pasting.
     * Still a textarea rather than an input, since some password managers scan the page on every
     * input focus, which causes a huge input lag.
     */
    singleLine?: boolean;
  } = $props();

  function handleFocus(e: FocusEvent & { currentTarget: HTMLTextAreaElement }) {
    // Every keystroke is applied live, but undone at once
    appState.undoStack.beginGroup();
    onfocus?.(e);
  }

  function handleBlur(e: FocusEvent & { currentTarget: HTMLTextAreaElement }) {
    appState.undoStack.endGroup();
    onblur?.(e);
  }

  function handleKeydown(e: KeyboardEvent & { currentTarget: HTMLTextAreaElement }) {
    if (singleLine && e.key === "Enter") {
      e.preventDefault();
      e.currentTarget.blur();
    }
    onkeydown?.(e);
  }

  function handleInput(e: Event & { currentTarget: HTMLTextAreaElement }) {
    value = e.currentTarget.value;
    oninput?.(e);
  }

  function handlePaste(e: ClipboardEvent & { currentTarget: HTMLTextAreaElement }) {
    const text = e.clipboardData?.getData("text/plain");
    if (singleLine && text && /[\r\n]/.test(text)) {
      e.preventDefault();
      const textarea = e.currentTarget;
      textarea.setRangeText(text.replace(/\s*[\r\n]+\s*/g, " "), textarea.selectionStart, textarea.selectionEnd, "end");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    }
    onpaste?.(e);
  }
</script>

<!--
  Not bind:value: hydrating a bound field writes back whatever the browser restored into it on
  reload (form state is restored by position, so another tag's value), and every write here is
  a pending OSM edit. The value only flows out on input events; autocomplete="off" also keeps
  the browser from restoring the field at all.
-->
<EditableTooltip>
  {#snippet children(tooltipProps)}
    <textarea
      class={cn(
        "bg-none rounded-sm m-0 appearance-none field-sizing-content resize-none self-start outline-none focus:outline-1 focus:outline-offset-2 focus:outline-ring",
        // Left/right padding (issue #483) with a negative margin so the text stays aligned,
        // like editable-length did before the padding moved here
        "px-1 py-0 -mx-1",
        // Only look editable when actually logged in to OSM (issue #483)
        appState.osmUser.loggedIn ? "hover:bg-accent" : "cursor-default",
        singleLine && "whitespace-nowrap overflow-hidden",
        className,
      )}
      value={value ?? ""}
      disabled={!appState.osmUser.loggedIn}
      rows={singleLine ? 1 : undefined}
      enterkeyhint={singleLine ? "done" : undefined}
      autocomplete="off"
      {...tooltipProps}
      {...props}
      onfocus={handleFocus}
      onblur={handleBlur}
      onkeydown={handleKeydown}
      onpaste={handlePaste}
      oninput={handleInput}></textarea>
  {/snippet}
</EditableTooltip>
