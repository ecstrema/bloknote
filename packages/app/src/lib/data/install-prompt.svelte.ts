/**
 * The deferred install prompt of browsers supporting programmatic installs (issue #649): the
 * button is only shown while the browser offers it, and disappears once the app is installed.
 */
interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
}

let deferred = $state<InstallPromptEvent | undefined>();

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    // Prevent the browser's own mini-infobar: the About page button replaces it
    event.preventDefault();
    deferred = event as InstallPromptEvent;
  });
  window.addEventListener("appinstalled", () => {
    deferred = undefined;
  });
}

export const installPrompt = {
  /** Whether the browser currently lets the user install the app from the page */
  get available(): boolean {
    return deferred !== undefined;
  },
  async install(): Promise<void> {
    const event = deferred;
    deferred = undefined;
    await event?.prompt();
  },
};
