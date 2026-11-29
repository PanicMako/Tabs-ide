import { describeRelayIntent, isRelayMessage, parseRelayCommand } from "@tabs/shared/relayCommand";
import { useMemo, useRef } from "react";

/** The quiet line under the composer while a message is addressed to Relay. */
export function RelayComposerHint({ prompt }: { prompt: string }) {
  const active = isRelayMessage(prompt);
  const line = useMemo(() => {
    if (!active) return null;
    const intent = parseRelayCommand(prompt);
    const text = describeRelayIntent(intent);
    return intent.type === "create" || intent.type === "complete"
      ? `${text} ↵ saves instantly`
      : text;
  }, [active, prompt]);
  // Keep the last line while the hint folds away, so it fades instead of blanking.
  const last = useRef("");
  if (line !== null) last.current = line;
  return (
    <div
      aria-live="polite"
      data-chat-composer-hint="relay"
      className="grid transition-[grid-template-rows,opacity] duration-150 ease-out motion-reduce:transition-none data-[open=false]:grid-rows-[0fr] data-[open=false]:opacity-0 data-[open=true]:grid-rows-[1fr] data-[open=true]:opacity-100"
      data-open={active}
    >
      <div className="overflow-hidden">
        <p className="px-3 pb-2 text-xs text-muted-foreground sm:px-4">{line ?? last.current}</p>
      </div>
    </div>
  );
}
