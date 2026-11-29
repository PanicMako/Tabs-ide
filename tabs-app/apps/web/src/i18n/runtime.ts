import { appAtomRegistry } from "../state/atomRegistry";
import { clientSettingsAtom } from "../state/settings";
import { DEFAULT_LOCALE, resolveWebLocaleSelection } from "./locales";
import { setActiveLocale, type TranslationCatalog } from "./messages";

type LocaleTranslations = Record<string, TranslationCatalog>;

export interface I18nSnapshot {
  readonly locale: string;
  readonly formattingLocale: string | undefined;
  readonly translations: Readonly<LocaleTranslations>;
}

const LOCALE_LOADERS: Readonly<
  Record<string, () => Promise<{ readonly default: TranslationCatalog }>>
> = {
  de: () => import("./translations/de.json"),
  es: () => import("./translations/es.json"),
  fr: () => import("./translations/fr.json"),
  ja: () => import("./translations/ja.json"),
  ko: () => import("./translations/ko.json"),
  "pt-BR": () => import("./translations/pt-BR.json"),
  ru: () => import("./translations/ru.json"),
  sv: () => import("./translations/sv.json"),
  zh: () => import("./translations/zh.json"),
};

const loadedTranslations: LocaleTranslations = { [DEFAULT_LOCALE]: {} };
const pendingLoads = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
let snapshot: I18nSnapshot = {
  locale: DEFAULT_LOCALE,
  formattingLocale: undefined,
  translations: { ...loadedTranslations },
};
let requestedLocale: ReturnType<typeof resolveWebLocaleSelection> = {
  catalogLocale: DEFAULT_LOCALE,
  formattingLocale: undefined,
};
let started = false;
let unsubscribeSettings: (() => void) | null = null;
let readyPromise: Promise<void> = Promise.resolve();

function loadLocale(
  locale: string,
  loaderOverride?: (locale: string) => Promise<TranslationCatalog>,
): Promise<void> {
  if (locale in loadedTranslations) return Promise.resolve();
  let load = pendingLoads.get(locale);
  if (!load) {
    const loader = loaderOverride
      ? () => loaderOverride(locale)
      : LOCALE_LOADERS[locale]
        ? () => LOCALE_LOADERS[locale]!().then((module) => module.default)
        : null;
    if (!loader) {
      return Promise.resolve();
    }
    // Leave failed or empty loads uncached: English renders now and the next request retries.
    load = loader()
      .then((translations) => {
        pendingLoads.delete(locale);
        if (translations && Object.keys(translations).length > 0) {
          loadedTranslations[locale] = translations;
        }
      })
      .catch(() => {
        pendingLoads.delete(locale);
      });
    pendingLoads.set(locale, load);
  }
  return load;
}

function activateLocale(locale: string): void {
  if (requestedLocale.catalogLocale !== locale) return;
  const { formattingLocale } = requestedLocale;
  const catalog = loadedTranslations[locale] ?? {};
  const effectiveLocale =
    locale !== DEFAULT_LOCALE && !(locale in loadedTranslations) ? DEFAULT_LOCALE : locale;
  if (
    snapshot.locale === effectiveLocale &&
    snapshot.formattingLocale === formattingLocale &&
    snapshot.translations[effectiveLocale] === catalog
  ) {
    return;
  }
  snapshot = {
    locale: effectiveLocale,
    formattingLocale,
    translations: { ...loadedTranslations },
  };
  setActiveLocale(effectiveLocale, catalog);
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = effectiveLocale;
  }
  for (const listener of listeners) listener();
}

function getHostPreferredLanguages(): ReadonlyArray<string> {
  if (typeof window !== "undefined") {
    const desktopLocales = window.desktopBridge?.getPreferredSystemLanguages?.();
    if (Array.isArray(desktopLocales) && desktopLocales.length > 0) {
      return desktopLocales;
    }
  }
  return typeof navigator !== "undefined" ? (navigator.languages ?? []) : [];
}

export function applyLanguageSetting(
  loaderOverride?: (locale: string) => Promise<TranslationCatalog>,
): void {
  const language = appAtomRegistry.get(clientSettingsAtom).language ?? DEFAULT_LOCALE;
  requestedLocale = resolveWebLocaleSelection(language, getHostPreferredLanguages());
  readyPromise = whenLocaleReady(loaderOverride);
}

export function startI18n(): () => void {
  if (!started) {
    started = true;
    unsubscribeSettings = appAtomRegistry.subscribe(clientSettingsAtom, () =>
      applyLanguageSetting(),
    );
    applyLanguageSetting();
  }
  return () => {
    unsubscribeSettings?.();
    unsubscribeSettings = null;
    started = false;
  };
}

/** Resolves once the requested locale's translations are ready; immediate for English. */
export function whenLocaleReady(
  loaderOverride?: (locale: string) => Promise<TranslationCatalog>,
): Promise<void> {
  const locale = requestedLocale.catalogLocale;
  if (locale === DEFAULT_LOCALE) {
    activateLocale(locale);
    return Promise.resolve();
  }
  return loadLocale(locale, loaderOverride).then(() => activateLocale(locale));
}

export function getLatestLocaleReadyPromise(): Promise<void> {
  return readyPromise;
}

export function subscribeI18n(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getI18nSnapshot(): I18nSnapshot {
  return snapshot;
}

export function getFormattingLocale(): string | undefined {
  return snapshot.formattingLocale;
}

export function resetI18nForTesting(): void {
  unsubscribeSettings?.();
  unsubscribeSettings = null;
  started = false;
  pendingLoads.clear();
  for (const key of Object.keys(loadedTranslations)) {
    if (key !== DEFAULT_LOCALE) {
      delete loadedTranslations[key];
    }
  }
  requestedLocale = { catalogLocale: DEFAULT_LOCALE, formattingLocale: undefined };
  snapshot = {
    locale: DEFAULT_LOCALE,
    formattingLocale: undefined,
    translations: { [DEFAULT_LOCALE]: {} },
  };
  readyPromise = Promise.resolve();
  setActiveLocale(DEFAULT_LOCALE, {});
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = DEFAULT_LOCALE;
  }
  for (const listener of listeners) listener();
}
