import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { supportingFont } from "./fonts";

/** A line of quiet supporting text under a control, optionally an error or a warning. */
export function Hint({
  children,
  className,
  tone,
  role,
  id,
}: {
  children: ReactNode;
  className?: string;
  tone?: "error" | "warning";
  role?: "status" | "alert";
  id?: string;
}) {
  return (
    <p
      id={id}
      role={role}
      className={cn(
        "min-w-0 wrap-anywhere text-xs leading-relaxed",
        tone === "error"
          ? "text-destructive-foreground"
          : tone === "warning"
            ? "text-warning-foreground"
            : "text-muted-foreground",
        className,
      )}
      style={supportingFont}
    >
      {children}
    </p>
  );
}
