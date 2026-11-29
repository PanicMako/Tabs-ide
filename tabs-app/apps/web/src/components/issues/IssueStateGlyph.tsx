import type { IssueState } from "@tabs/contracts";
import { CircleCheckIcon, CircleIcon } from "lucide-react";
import { cn } from "~/lib/utils";

/** Open is a hollow circle, closed is a check circle. Both follow the text colour. */
export function IssueStateGlyph({
  state,
  className,
}: {
  state: Pick<IssueState, "category">;
  className?: string;
}) {
  const Icon = state.category === "closed" ? CircleCheckIcon : CircleIcon;
  return (
    <Icon
      aria-hidden="true"
      data-slot="issue-state-glyph"
      data-category={state.category}
      className={cn("issue-state-glyph", className)}
    />
  );
}
