import type { CSSProperties } from "react";

/** The theme's font roles, as inline styles. The page never names a font of its own. */
export const rowFont: CSSProperties = { fontFamily: "var(--font-row, var(--font-sans))" };
export const supportingFont: CSSProperties = {
  fontFamily: "var(--font-supporting, var(--font-sans))",
};
export const metaFont: CSSProperties = { fontFamily: "var(--font-ui-meta, var(--font-sans))" };
export const sectionFont: CSSProperties = { fontFamily: "var(--font-section, var(--font-sans))" };
export const monoFont: CSSProperties = { fontFamily: "var(--font-mono, monospace)" };
