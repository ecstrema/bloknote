type LoginPromptProvider = "osm" | "atproto";

/**
 * One shared login dialog for every feature that needs an account (issues #426, #429, #432, #433
 * and #435): the dialog is mounted once in the world layout and opened from anywhere with
 * {@link LoginPrompt.open}, so pending prompts never stack and every entry point looks the same.
 * A redirect can open it directly with a `?login=osm` or `?login=atproto` URL parameter.
 */
class LoginPrompt {
  /** The provider the caller asked for, or undefined while the dialog is closed */
  provider = $state<LoginPromptProvider>();

  open(provider: LoginPromptProvider = "osm") {
    this.provider = provider;
  }

  close() {
    this.provider = undefined;
  }

  get openState(): boolean {
    return this.provider !== undefined;
  }
}

export const loginPrompt = new LoginPrompt();
