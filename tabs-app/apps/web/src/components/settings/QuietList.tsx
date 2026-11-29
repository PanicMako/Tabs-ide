import type { ReactNode } from "react";
import { cn } from "../../lib/utils";
import "./quiet-list.css";

/** A calm hairline list for editable settings content (presets, sign-ins, filters). */
export function QuietList({
  children,
  empty,
  className,
  "aria-label": ariaLabel,
}: {
  children?: ReactNode;
  /** Shown when there are no rows, so an empty list explains itself. */
  empty?: ReactNode;
  className?: string;
  "aria-label"?: string;
}) {
  if (!children && empty) return <p className="quiet-list-empty">{empty}</p>;
  return (
    <ul className={cn("quiet-list", className)} aria-label={ariaLabel}>
      {children}
    </ul>
  );
}

export function QuietListRow({
  label,
  meta,
  title,
  actions,
  children,
}: {
  label?: ReactNode;
  meta?: ReactNode;
  title?: string;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="quiet-list-row">
      <div className="quiet-list-main">
        {label ? (
          <span className="quiet-list-label" title={title}>
            {label}
          </span>
        ) : null}
        {meta ? <span className="quiet-list-meta">{meta}</span> : null}
        {children}
      </div>
      {actions ? <div className="quiet-list-actions">{actions}</div> : null}
    </li>
  );
}
