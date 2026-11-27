import { resolveLocale } from "@tabs/client-runtime/locales";

export const DEFAULT_LOCALE = "en";
export const SUPPORTED_LOCALES = [
  DEFAULT_LOCALE,
  "de",
  "es",
  "fr",
  "ja",
  "ko",
  "pt-BR",
  "ru",
  "sv",
  "zh",
] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export function resolveWebLocaleSelection(language: string, browserLocales: ReadonlyArray<string>) {
  const catalogLocale = resolveLocale(language, browserLocales, SUPPORTED_LOCALES, DEFAULT_LOCALE);
  // Undefined formats with the host locale: "system", and English over a regional English browser.
  const keepEnglishRegion =
    language === DEFAULT_LOCALE && /^en(?:-|$)/i.test(browserLocales[0] ?? "");
  const formattingLocale = language === catalogLocale && !keepEnglishRegion ? language : undefined;
  return { catalogLocale, formattingLocale };
}
