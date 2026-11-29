import type { ComponentProps } from "react";
import { cn } from "../../lib/utils";

/**
 * Hairline groups for the Workspace page. They keep the Card* names the page already uses, but
 * draw a quiet divided section (no raised surface, no shadow) so the page reads like Themes:
 * a hairline, a row-font title, one supporting line, then the controls on a shared left edge.
 */
export function Card({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="workspace-group"
      className={cn(
        "border-t border-border/55 py-5 first:border-t-0 first:pt-0 focus-visible:outline-none",
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="workspace-group-header"
      className={cn("flex flex-col gap-1 pb-3", className)}
      {...props}
    />
  );
}

export function CardTitle({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="workspace-group-title"
      className={cn("text-[14.5px] leading-snug text-foreground", className)}
      style={{
        fontFamily: "var(--font-row, var(--font-sans))",
        fontWeight: "var(--font-row-weight, 500)" as React.CSSProperties["fontWeight"],
        letterSpacing: "var(--font-row-tracking, 0.035em)",
      }}
      {...props}
    />
  );
}

export function CardDescription({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="workspace-group-description"
      className={cn("text-xs leading-relaxed text-muted-foreground/80", className)}
      style={{
        fontFamily: "var(--font-supporting, var(--font-sans))",
        fontWeight: "var(--font-supporting-weight, 400)" as React.CSSProperties["fontWeight"],
      }}
      {...props}
    />
  );
}

export function CardContent({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="workspace-group-content" className={cn(className)} {...props} />;
}
