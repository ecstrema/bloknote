import { loadLocale } from "wuchale/load-utils";
import { locales } from "../locales/data.js";
import { loadRegionNames } from "./data/region-names.js";
import "../locales/main.loader.svelte.js";

export type Locale = (typeof locales)[number];
export { locales };

/** Names are not translated: each language is shown in itself */
export const localeNames: Record<Locale, string> = {
  en: "English",
  de: "Deutsch",
  fr: "Français",
  es: "Español",
  it: "Italiano",
  pt: "Português",
};

const STORAGE_KEY = "bloknote:locale";
export const isLocale = (value: string | null | undefined): value is Locale => locales.includes(value as Locale);

export const i18n = $state<{ locale: Locale }>({ locale: "en" });

/** Sequential id of the latest locale switch: only the newest one may commit (issue #631) */
let latestSwitch = 0;

/**
 * Loads a locale with a few retries: a single failed catalog chunk fetch (flaky mobile network)
 * used to leave that chunk untranslated forever, mixing languages until a reload (issue #631).
 */
async function loadWithRetry(load: () => Promise<void>): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await load();
      return;
    } catch (cause) {
      if (attempt >= 2) throw cause;
      await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** attempt));
    }
  }
}

export async function setLocale(locale: Locale) {
  const switchId = ++latestSwitch;
  // The account sync and the device preference can race on startup: both load their catalogs,
  // and only the newest switch is allowed to commit (issue #631)
  await Promise.all([
    loadWithRetry(() => loadLocale(locale)),
    loadWithRetry(() => loadRegionNames(locale)),
  ]);
  if (switchId !== latestSwitch) return;
  i18n.locale = locale;
  document.documentElement.lang = locale;
  localStorage.setItem(STORAGE_KEY, locale);
}

/** The saved language, else the one of the browser. Loaded after the English prerendered pages hydrated. */
export async function initLocale() {
  const stored = localStorage.getItem(STORAGE_KEY);
  const preferred = isLocale(stored) ? stored : navigator.languages.map((l) => l.split("-")[0]).find(isLocale);
  if (preferred && preferred !== i18n.locale) await setLocale(preferred);
}
