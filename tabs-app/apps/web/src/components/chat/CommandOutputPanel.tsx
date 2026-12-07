import type {
  EnvironmentId,
  OrchestrationV2CommandOutputFrame,
  OrchestrationV2SubscribeCommandOutputInput,
} from "@tabs/contracts";
import { ChevronDownIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { environmentApi } from "../../connection/environmentApiRegistry";
import { useT } from "~/i18n/I18nProvider";
import { formatDuration } from "../../session-logic";
import { AnimatedHeight } from "../AnimatedHeight";
import { Button } from "../ui/button";
import "./conversation-cards.css";

export function CommandOutputPanel({
  environmentId,
  threadId,
  itemId,
  fallback,
  active,
  command,
}: OrchestrationV2SubscribeCommandOutputInput & {
  environmentId?: EnvironmentId | undefined;
  fallback?: string | undefined;
  active: boolean;
  /** Shown in the header so the output is attributable on its own. */
  command?: string | undefined;
}) {
  const t = useT();
  const [state, setState] = useState<{
    frame?: OrchestrationV2CommandOutputFrame | undefined;
    error?: { detail?: string } | undefined;
    legacy?: boolean | undefined;
  }>({});
  const [retry, setRetry] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const startedAt = useRef(Date.now());
  const [elapsedMs, setElapsedMs] = useState(0);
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
  }, [text, collapsed]);

  const running = state.frame ? state.frame.running : state.legacy ? active : false;
  useEffect(() => {
    if (!running) return;
    const tick = () => setElapsedMs(Date.now() - startedAt.current);
    const timer = window.setInterval(tick, 1_000);
    return () => window.clearInterval(timer);
  }, [running]);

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
  const headStatus = state.error
    ? t("Unavailable")
    : running
      ? elapsedMs >= 1_000
        ? `${t("Running")} · ${formatDuration(elapsedMs)}`
        : t("Running")
      : state.frame || state.legacy
        ? t("Finished")
        : t("Loading…");

  return (
    <div className="cmd-output" aria-label={t("Command output")}>
      <div className="cmd-output-head">
        {command ? (
          <span className="cmd-output-command" title={command}>
            {command}
          </span>
        ) : (
          <span className="flex-1">{t("Command output")}</span>
        )}
        <span className="cmd-output-status">{headStatus}</span>
        {text && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-expanded={!collapsed}
            aria-label={collapsed ? t("Show command output") : t("Hide command output")}
            onClick={() => setCollapsed((value) => !value)}
          >
            <ChevronDownIcon
              aria-hidden="true"
              className={collapsed ? "-rotate-90 transition-transform" : "transition-transform"}
            />
          </Button>
        )}
      </div>
      {state.error ? (
        <div className="cmd-output-error">
          <p role="alert">{state.error.detail || t("Could not read output.")}</p>
          <Button variant="ghost" size="xs" onClick={() => setRetry((value) => value + 1)}>
            {t("Retry")}
          </Button>
        </div>
      ) : (
        <p role="status" className={text ? "sr-only" : "cmd-output-note"}>
          {status}
        </p>
      )}
      {state.frame?.truncated && (
        <p className="cmd-output-note">{t("Earlier output is omitted.")}</p>
      )}
      <AnimatedHeight>
        {text && !collapsed && (
          <div
            ref={output}
            role="region"
            aria-label={t("Scroll command output")}
            tabIndex={0}
            className="cmd-output-body"
            onScroll={({ currentTarget }) => {
              following.current =
                currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight <
                8;
            }}
          >
            <pre className="cmd-output-text">{text}</pre>
          </div>
        )}
      </AnimatedHeight>
    </div>
  );
}
