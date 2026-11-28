import type {
  EnvironmentId,
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2SubscribeCommandOutputInput,
} from "@tabs/contracts";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { environmentApi } from "../../connection/environmentApiRegistry";
import { useT } from "~/i18n/I18nProvider";
import { Button } from "../ui/button";

export function CommandOutputPanel({
  environmentId,
  threadId,
  itemId,
  fallback,
  active,
}: OrchestrationV2SubscribeCommandOutputInput & {
  environmentId?: EnvironmentId | undefined;
  fallback?: string | undefined;
  active: boolean;
}) {
  const t = useT();
  const [state, setState] = useState<{
    frame?: OrchestrationV2CommandOutputFrame | undefined;
    error?: { detail?: string } | undefined;
    legacy?: boolean | undefined;
  }>({});
  const [retry, setRetry] = useState(0);
  const output = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const text = state.frame?.text ?? fallback ?? "";

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    setState({});
    void environmentApi(environmentId)
      .then(async (api) => {
        if (disposed) return;
        const config = await api.server.getConfig();
        if (disposed) return;
        const subscribe = api.orchestration.subscribeCommandOutput;
        if (config.environment.capabilities.commandOutputStreaming !== true || !subscribe) {
          setState({ legacy: true });
          return;
        }
        unsubscribe = subscribe(
          { threadId, itemId },
          (frame) => {
            setState({ frame });
          },
          (error) => setState((previous) => ({ ...previous, error: { detail: error.message } })),
        );
      })
      .catch((error: unknown) => {
        if (!disposed) {
          setState({
            error: error instanceof Error && error.message ? { detail: error.message } : {},
          });
        }
      });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [environmentId, itemId, retry, threadId]);

  useLayoutEffect(() => {
    const panel = output.current;
    if (panel && following.current) panel.scrollTop = panel.scrollHeight;
  }, [text]);

  const status =
    state.frame?.running === false || (state.legacy && !active)
      ? text
        ? ""
        : t("No output.")
      : state.frame || state.legacy
        ? state.legacy
          ? t("Output will appear when the command finishes.")
          : t("Command is running.")
        : t("Loading command output…");

  return (
    <div className="mt-1 grid gap-1" aria-label={t("Command output")}>
      {state.error ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-destructive">
          <p role="alert">{state.error.detail || t("Could not read output.")}</p>
          <Button variant="ghost" size="xs" onClick={() => setRetry((value) => value + 1)}>
            {t("Retry")}
          </Button>
        </div>
      ) : (
        <p role="status" className={text ? "sr-only" : "text-xs text-muted-foreground"}>
          {status}
        </p>
      )}
      {state.frame?.truncated && (
        <p className="text-xs text-muted-foreground">{t("Earlier output is omitted.")}</p>
      )}
      {text && (
        <div
          ref={output}
          role="region"
          aria-label={t("Scroll command output")}
          tabIndex={0}
          className="max-h-72 overflow-auto rounded-[var(--radius-control)] border border-border bg-background p-2 focus-visible:outline focus-visible:outline-ring"
          onScroll={({ currentTarget }) => {
            following.current =
              currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight < 8;
          }}
        >
          <pre className="whitespace-pre-wrap break-words text-xs text-muted-foreground">
            {text}
          </pre>
        </div>
      )}
    </div>
  );
}
