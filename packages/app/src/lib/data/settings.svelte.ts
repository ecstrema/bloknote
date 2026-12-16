import { browser } from "$app/env";
import { isMapProviderDefaultEnabled, MAP_PROVIDERS, type MapProvider } from "./map-providers.js";

const STORAGE_KEY = "bloknote:low-data";
const MAP_PROVIDERS_STORAGE_KEY = "bloknote:map-providers";
const UNITS_STORAGE_KEY = "bloknote:units";

export type Units = "metric" | "imperial";

/** Imperial is opt-in: absence of the stored preference means metric (issue #609) */
function initialUnits(): Units {
  if (!browser) return "metric";
  return localStorage.getItem(UNITS_STORAGE_KEY) === "imperial" ? "imperial" : "metric";
}

function initialValue(): boolean {
  if (!browser) return false;
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored !== null) return stored === "true";
  return connectionSaveData();
}

/** The implicit default when no preference is stored */
function connectionSaveData(): boolean {
  return (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
}

function initialMapProviderOverrides(): Record<string, boolean> {
  if (!browser) return {};
  try {
    const raw = JSON.parse(localStorage.getItem(MAP_PROVIDERS_STORAGE_KEY) ?? "{}");
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      return Object.fromEntries(
        Object.entries(raw).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"),
      );
    }
  } catch {
    // Ignore invalid stored preferences
  }
  return {};
}

class Settings {
  /** When enabled, the whole dataset is never downloaded automatically: pages fetch only what they show. */
  #lowData = $state(initialValue());
  #mapProviderOverrides = $state<Record<string, boolean>>(initialMapProviderOverrides());
  /** Units of the temperatures and heights shown to the user (issue #609): the OSM values stay metric */
  #units = $state<Units>(initialUnits());

  get units(): Units {
    return this.#units;
  }

  get imperial(): boolean {
    return this.#units === "imperial";
  }

  set units(value: Units) {
    this.#units = value;
    if (!browser) return;
    if (value === "metric") localStorage.removeItem(UNITS_STORAGE_KEY);
    else localStorage.setItem(UNITS_STORAGE_KEY, value);
  }

  get lowData() {
    return this.#lowData;
  }

  set lowData(value: boolean) {
    this.#lowData = value;
    if (!browser) return;
    // Settings at their default value are not stored: absence means the same behavior
    if (value === connectionSaveData()) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, String(value));
  }

  isMapProviderEnabled(id: string, isMobile: boolean): boolean {
    const override = this.#mapProviderOverrides[id];
    if (override !== undefined) return override;
    const provider = MAP_PROVIDERS.find((p) => p.id === id);
    return provider ? isMapProviderDefaultEnabled(provider, isMobile) : false;
  }

  setMapProviderEnabled(id: string, enabled: boolean, isMobile?: boolean) {
    this.#mapProviderOverrides = { ...this.#mapProviderOverrides, [id]: enabled };
    this.#persistMapProviders(isMobile);
  }

  toggleMapProvider(id: string, isMobile: boolean) {
    this.setMapProviderEnabled(id, !this.isMapProviderEnabled(id, isMobile), isMobile);
  }

  /** Stores only the overrides that differ from the provider defaults, and nothing at all when there are none */
  #persistMapProviders(isMobile?: boolean) {
    if (!browser) return;
    const overrides =
      isMobile === undefined
        ? this.#mapProviderOverrides
        : Object.fromEntries(
            Object.entries(this.#mapProviderOverrides).filter(([id, enabled]) => {
              const provider = MAP_PROVIDERS.find((p) => p.id === id);
              return !provider || isMapProviderDefaultEnabled(provider, isMobile) !== enabled;
            }),
          );
    if (Object.keys(overrides).length === 0) localStorage.removeItem(MAP_PROVIDERS_STORAGE_KEY);
    else localStorage.setItem(MAP_PROVIDERS_STORAGE_KEY, JSON.stringify(overrides));
  }

  getEnabledMapProviders(isMobile: boolean): MapProvider[] {
    return MAP_PROVIDERS.filter((provider) => this.isMapProviderEnabled(provider.id, isMobile));
  }
}

export const settings = new Settings();
