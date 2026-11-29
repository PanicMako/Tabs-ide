import type {
  EnvironmentId,
  OrchestrationV2NativeChildStep,
  OrchestrationV2NativeChildWork,
  ThreadId,
} from "@tabs/contracts";
import { useCallback, useEffect, useState } from "react";

import { environmentApi } from "../../connection/environmentApiRegistry";
import { useT } from "../../i18n/I18nProvider";
import { Button } from "../ui/button";
import "../dialog-parts.css";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";

const stepLabel = (type: string) => {
  const words = type.toLowerCase().replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Read-only view of what a provider-native subagent's children did. Loads only while open. */
export function NativeChildWorkDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        {t("Subagent work")}
      </Button>
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("Subagent work")}</DialogTitle>
          <DialogDescription>
            {t("Read only. These subagents cannot take messages.")}
          </DialogDescription>
        </DialogHeader>
        {open ? <NativeChildWorkContent {...props} /> : null}
      </DialogPopup>
    </Dialog>
  );
}

type LoadState =
  | { readonly status: "loading" }
  | { readonly status: "failed"; readonly message: string }
  | { readonly status: "ready"; readonly children: ReadonlyArray<OrchestrationV2NativeChildWork> };

function NativeChildWorkContent(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const t = useT();
  const { environmentId, threadId } = props;
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [refreshCount, setRefreshCount] = useState(0);
  const refresh = useCallback(() => setRefreshCount((count) => count + 1), []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches from the server while the dialog is open
  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    environmentApi(environmentId)
      .then((api) => api.orchestration.getNativeChildWork({ threadId }))
      .then((result) => {
        if (!cancelled) setState({ status: "ready", children: result.children });
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setState({
          status: "failed",
          message: cause instanceof Error ? cause.message : "Failed to read the subagent's work.",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [environmentId, threadId, refreshCount]);

  return (
    <>
      <DialogPanel>
        {state.status === "failed" ? (
          <div role="alert" className="dlg-state" data-tone="error">
            <p className="dlg-state-title">{t("Could not read the subagent's work")}</p>
            <p className="dlg-state-line">{state.message}</p>
          </div>
        ) : state.status === "loading" ? (
          <div role="status" className="dlg-state">
            <p className="dlg-state-title">{t("Loading…")}</p>
          </div>
        ) : state.children.length === 0 ? (
          <div className="dlg-state">
            <p className="dlg-state-title">{t("No subagent work recorded")}</p>
            <p className="dlg-state-line">
              {t("The provider has no record of which subagents this call started.")}
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            {state.children.map((child) => (
              <NativeChild key={child.conversationId} child={child} />
            ))}
          </div>
        )}
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button size="sm" variant="outline" disabled={state.status === "loading"} onClick={refresh}>
          {t("Refresh")}
        </Button>
      </DialogFooter>
    </>
  );
}

function NativeChild(props: { readonly child: OrchestrationV2NativeChildWork }) {
  const t = useT();
  const { child } = props;
  const role = child.role || t("Subagent");
  return (
    <section
      aria-label={role}
      className="flex min-w-0 flex-col gap-2 border-t border-border/50 pt-4 first:border-t-0 first:pt-0"
    >
      <h3 className="text-sm font-medium text-foreground">{role}</h3>
      <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
        {child.prompt}
      </p>
      {child.truncated ? (
        <p className="text-xs text-muted-foreground">{t("Earlier steps are not shown.")}</p>
      ) : null}
      {child.steps === null ? (
        <p className="text-xs text-muted-foreground">{t("No transcript yet.")}</p>
      ) : (
        <ol className="m-0 flex list-none flex-col gap-3 border-s border-border/60 ps-3">
          {child.steps.map((step) => (
            <NativeChildStep key={step.index} step={step} />
          ))}
        </ol>
      )}
    </section>
  );
}

function NativeChildStep(props: { readonly step: OrchestrationV2NativeChildStep }) {
  const { step } = props;
  return (
    <li className="flex min-w-0 flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">
        {stepLabel(step.type)}
        {step.status !== null && step.status !== "DONE" ? ` · ${stepLabel(step.status)}` : ""}
      </span>
      {step.toolCalls.length === 0 ? null : (
        <code className="whitespace-pre-wrap break-all text-xs text-foreground">
          {step.toolCalls.map((call) => `${call.name} ${call.input}`).join("\n")}
        </code>
      )}
      {step.text === null ? null : (
        <pre className="dlg-mono max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-small bg-muted/30 px-2 py-1.5 text-foreground">
          {step.text}
        </pre>
      )}
    </li>
  );
}
