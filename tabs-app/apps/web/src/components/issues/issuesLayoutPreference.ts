import { useCallback, useState } from "react";

/** Layouts a person can pick. Classic stays in the code for tests only and is never selectable. */
export type IssuesLayoutId = "folio" | "triage";

export const ISSUES_LAYOUT_IDS: readonly IssuesLayoutId[] = ["folio", "triage"];
export const DEFAULT_ISSUES_LAYOUT: IssuesLayoutId = "folio";
export const ISSUES_LAYOUT_STORAGE_KEY = "tabs.issues.layout";

export function isIssuesLayoutId(value: unknown): value is IssuesLayoutId {
  return ISSUES_LAYOUT_IDS.some((id) => id === value);
}

/** A stored "classic" (or anything unknown) reads as the default layout. */
export function parseIssuesLayout(value: unknown): IssuesLayoutId {
  return isIssuesLayoutId(value) ? value : DEFAULT_ISSUES_LAYOUT;
}

function readLayout(): IssuesLayoutId {
  try {
    return parseIssuesLayout(localStorage.getItem(ISSUES_LAYOUT_STORAGE_KEY));
  } catch {
    return DEFAULT_ISSUES_LAYOUT;
  }
}

export function useIssuesLayout(): readonly [IssuesLayoutId, (layout: IssuesLayoutId) => void] {
  const [layout, setLayoutState] = useState<IssuesLayoutId>(readLayout);
  const setLayout = useCallback((next: IssuesLayoutId) => {
    setLayoutState(next);
    try {
      localStorage.setItem(ISSUES_LAYOUT_STORAGE_KEY, next);
    } catch {
      // Persistence is a convenience; the in-memory choice still applies.
    }
  }, []);
  return [layout, setLayout] as const;
}
