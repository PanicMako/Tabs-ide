import { DEFAULT_LOCALE } from "./locales";

export type TranslationCatalog = Readonly<Record<string, string>>;
export type MessageVariables = Readonly<Record<string, string | number>>;
export type MessageResolver = (message: string, variables?: MessageVariables) => string;

let activeLocale: string = DEFAULT_LOCALE;
let activeCatalog: TranslationCatalog = {};

/** The runtime calls this once the locale's catalog is loaded. */
export function setActiveLocale(locale: string, catalog: TranslationCatalog = {}): void {
  activeLocale = locale;
  activeCatalog = locale === DEFAULT_LOCALE ? {} : catalog;
}

/** The UI language for Intl formatting outside React; components use `useLocale()`. */
export function getActiveLocale(): string {
  return activeLocale;
}

export function getActiveCatalog(): TranslationCatalog {
  return activeCatalog;
}

export function interpolateMessage(template: string, variables?: MessageVariables): string {
  if (!variables) return template;
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (full, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(variables, key)) return full;
    const value = variables[key];
    return value === undefined ? full : String(value);
  });
}

export function resolveMessage(
  message: string,
  variables?: MessageVariables,
  catalog: TranslationCatalog = activeCatalog,
  locale: string = activeLocale,
): string {
  const translated = locale === DEFAULT_LOCALE ? undefined : catalog[message];
  const template = typeof translated === "string" && translated.length > 0 ? translated : message;
  return interpolateMessage(template, variables);
}

/**
 * Identity marker for translatable source strings used outside immediate JSX calls.
 */
export function msg(message: string): string {
  return message;
}

/**
 * Resolves a source string in the current UI language at call time. For code outside React
 * (toasts, stores, announcements). Components use `useT()` so they re-render on a switch.
 */
export const m: MessageResolver = (message, variables) => resolveMessage(message, variables);
