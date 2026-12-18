/**
 * Where the back controls of the non-map pages lead (issues #500, #634): the last page visited
 * outside of the settings/docs sections, remembered across navigations so "back" always goes
 * there instead of walking back through the section history or landing on the world root.
 */
const RETURN_STORAGE_KEY = "bloknote:settings-return";

export function getSettingsReturnPath(): string | undefined {
  try {
    return sessionStorage.getItem(RETURN_STORAGE_KEY) ?? undefined;
  } catch {
    // Session storage unavailable: the callers fall back to the map root
    return undefined;
  }
}

export function storeSettingsReturnPath(path: string) {
  try {
    sessionStorage.setItem(RETURN_STORAGE_KEY, path);
  } catch {
    // Session storage unavailable: the back button falls back to the map
  }
}