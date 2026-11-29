import type { ReactNode } from "react";
import "./companion.css";

/**
 * A quiet, honest panel state: loading (status) or failure (alert) with the reason in plain
 * words and, for failures, one action to try again. Same anatomy as the Issues empty states.
 */
export function CompanionState({
  kind,
  title,
  children,
  action,
}: {
  kind: "loading" | "error";
  title?: string | undefined;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role={kind === "loading" ? "status" : "alert"}
      data-state={kind}
      className="companion-state"
    >
      {title ? <p className="companion-state-title">{title}</p> : null}
      {children ? <p>{children}</p> : null}
      {action ? <div className="companion-state-action">{action}</div> : null}
    </div>
  );
}
