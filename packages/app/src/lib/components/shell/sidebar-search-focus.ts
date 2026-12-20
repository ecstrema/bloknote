/**
 * The sidebar search input, registered by the sidebar so that the `/` shortcut can focus it from
 * anywhere in the app (issue #693). The sidebar is only mounted on the world (map) pages.
 */
let input: HTMLInputElement | undefined;

export function registerSearchInput(element: HTMLInputElement | null): void {
  input = element ?? undefined;
}

export function focusSearchInput(): void {
  if (input?.isConnected) input.focus();
}