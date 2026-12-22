/**
 * Alba's interface languages.
 *
 * Every user-facing text lives in a message catalogue (./messages/*.ts), one module per area of
 * the interface, with the same keys in every language. The server never sends user-facing text:
 * it sends error codes and notification keys, translated here.
 *
 * Adding a language: add it to LANGUAGES, give it a locale in LOCALES, and add its column to
 * every catalogue (TypeScript reports any missing key).
 */
import { useSyncExternalStore } from "react";
import { catalogue } from "./messages";

export const LANGUAGES = ["pt-BR", "en"] as const;
export type Language = (typeof LANGUAGES)[number];

/** Each language's name in itself, for the language picker. */
export const LANGUAGE_NAMES: Record<Language, string> = { "pt-BR": "Português (Brasil)", en: "English" };
/** Locale used for dates, numbers and sorting. */
export const LOCALES: Record<Language, string> = { "pt-BR": "pt-BR", en: "en-US" };

export type Params = Record<string, string | number | null | undefined>;

const STORAGE_KEY = "alba-language";

function initialLanguage(): Language {
  const fromUrl = new URLSearchParams(location.search).get("lang");
  if (isLanguage(fromUrl)) return fromUrl;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isLanguage(stored)) return stored;
  } catch {
    /* storage unavailable */
  }
  return navigator.language?.toLowerCase().startsWith("pt") ? "pt-BR" : "en";
}

export function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && (LANGUAGES as readonly string[]).includes(value);
}

let current: Language = initialLanguage();
const listeners = new Set<() => void>();
document.documentElement.lang = current;

/** Switch the interface language (called when settings load or change). */
export function setLanguage(language: unknown) {
  if (!isLanguage(language) || language === current) return;
  current = language;
  document.documentElement.lang = language;
  try {
    localStorage.setItem(STORAGE_KEY, language);
  } catch {
    /* storage unavailable */
  }
  listeners.forEach((fn) => fn());
}

export function language(): Language {
  return current;
}

export function locale(): string {
  return LOCALES[current];
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Re-render a component when the language changes; returns the translate function. */
export function useT() {
  useSyncExternalStore(subscribe, language);
  return t;
}

type CatalogueKey = keyof (typeof catalogue)["pt-BR"] & string;
/** "x_one" / "x_other" plural variants are looked up through their base key "x". */
type PluralBase<K> = K extends `${infer B}_one` ? B : K extends `${infer B}_other` ? B : never;
export type MessageKey = CatalogueKey | PluralBase<CatalogueKey>;

function interpolate(text: string, params?: Params) {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (match, name) => (params[name] ?? match).toString());
}

/**
 * Translate a key. With a numeric `count` param, "<key>_one" / "<key>_other" variants are used
 * when they exist (plural rules of the current locale).
 */
export function t(key: MessageKey, params?: Params): string {
  const table = catalogue[current] as Record<string, string>;
  let k: string = key;
  if (params && typeof params.count === "number") {
    const form = new Intl.PluralRules(locale()).select(params.count);
    if (`${key}_${form}` in table) k = `${key}_${form}`;
    else if (`${key}_other` in table) k = `${key}_other`;
  }
  const text = table[k] ?? (catalogue["pt-BR"] as Record<string, string>)[k] ?? key;
  return interpolate(text, params);
}

/** Translate a key that comes from data (server codes, notification keys); null if unknown. */
export function tMaybe(key: string | null | undefined, params?: Params): string | null {
  if (!key) return null;
  const table = catalogue[current] as Record<string, string>;
  return key in table || `${key}_other` in table ? t(key as MessageKey, params) : null;
}

// ---------------------------------------------------------------- formatting helpers
export function formatNumber(n: number, options?: Intl.NumberFormatOptions) {
  return n.toLocaleString(locale(), options);
}

export function formatDate(d: Date | number, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(locale(), options).format(d);
}

export function compareText(a: string, b: string) {
  return a.localeCompare(b, locale(), { sensitivity: "base", numeric: true });
}

/** Human-readable size: 1.5 MB / 1,5 MB. */
export function formatSize(bytes = 0) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${formatNumber(n, { maximumFractionDigits: n < 10 && i > 0 ? 1 : 0 })} ${units[i]}`;
}

/** Message for an error thrown by the API client (error code from the server) or anything else. */
export function errorText(error: unknown): string {
  const e = error as { code?: string; params?: Params; message?: string } | null;
  if (e?.code) {
    const text = tMaybe(`error.${e.code}`, e.params);
    if (text) return text;
    return t("error.unknown_code", { code: e.code });
  }
  return t("error.generic");
}
