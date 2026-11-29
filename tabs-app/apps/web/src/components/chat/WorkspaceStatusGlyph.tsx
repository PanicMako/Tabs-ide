import { CheckIcon, CircleDashedIcon, CircleIcon, LoaderIcon, XIcon } from "lucide-react";

import { cn } from "~/lib/utils";

/** A quiet, neutral glyph for the state of an agent, task or run. The word sits beside it. */
export function WorkspaceStatusGlyph({
  status,
  className,
}: {
  readonly status: string;
  readonly className?: string;
}) {
  const value = status.toLowerCase();
  const props = { "aria-hidden": true, className: cn("size-3.5 shrink-0", className) } as const;
  if (/(run|work|progress|start|pending|queued)/.test(value)) {
    return <LoaderIcon {...props} className={cn(props.className, "animate-spin")} />;
  }
  if (/(complete|done|success|ok|accepted)/.test(value)) return <CheckIcon {...props} />;
  if (/(fail|error|cancel|stop|reject|interrupt)/.test(value)) return <XIcon {...props} />;
  if (/(pause|wait|disabled|idle)/.test(value)) return <CircleDashedIcon {...props} />;
  return <CircleIcon {...props} />;
}
