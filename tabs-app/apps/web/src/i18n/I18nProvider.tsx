import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { resolveMessage, type MessageResolver, type MessageVariables } from "./messages";
import { getI18nSnapshot, subscribeI18n, type I18nSnapshot } from "./runtime";

const I18nContext = createContext<I18nSnapshot | null>(null);

export function I18nProvider({ children }: { readonly children: ReactNode }) {
  const snapshot = useSyncExternalStore(subscribeI18n, getI18nSnapshot, getI18nSnapshot);
  return <I18nContext value={snapshot}>{children}</I18nContext>;
}

function useActiveI18nSnapshot(): I18nSnapshot {
  const ctx = useContext(I18nContext);
  const storeSnapshot = useSyncExternalStore(subscribeI18n, getI18nSnapshot, getI18nSnapshot);
  return ctx ?? storeSnapshot;
}

export function useLocale(): string {
  return useActiveI18nSnapshot().locale;
}

export function useFormattingLocale(): string | undefined {
  return useActiveI18nSnapshot().formattingLocale;
}

export function useT(): MessageResolver {
  const { locale, translations } = useActiveI18nSnapshot();
  const catalog = translations[locale] ?? {};
  return useCallback(
    (message: string, variables?: MessageVariables) =>
      resolveMessage(message, variables, catalog, locale),
    [catalog, locale],
  );
}

/** Replaces a single `{slot}` placeholder inside a translated string with a React node. */
export function renderMessageSlot(template: string, slot: string, node: ReactNode): ReactNode {
  const token = `{${slot}}`;
  const index = template.indexOf(token);
  if (index === -1) return template;
  return (
    <>
      {template.slice(0, index)}
      {node}
      {template.slice(index + token.length)}
    </>
  );
}
