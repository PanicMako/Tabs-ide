import type { EnvironmentId, NativeApi, SourceControlSignInPrompt } from "@tabs/contracts";
import { useEffect, useRef, useState } from "react";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { ensureNativeApi } from "~/nativeApi";
import { environmentApi } from "~/connection/environmentApiRegistry";
import { toastManager } from "~/components/ui/toast";
import { renderMessageSlot, useT } from "~/i18n/I18nProvider";

const input = { provider: "github", host: "github.com" } as const;

export function GitHubRepositorySignInDialog({
  environmentId,
  onClose,
  onComplete,
  onUseTerminal,
}: {
  readonly environmentId: EnvironmentId;
  readonly onClose: () => void;
  readonly onComplete: () => void;
  readonly onUseTerminal: (() => void) | undefined;
}) {
  const t = useT();
  const [prompt, setPrompt] = useState<SourceControlSignInPrompt | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const complete = useRef(onComplete);
  complete.current = onComplete;

  useEffect(() => {
    let api: NativeApi | undefined;
    let active = true;
    let flowId: string | null = null;
    const cancel = (id: string) =>
      api?.sourceControl.signInCancel({ ...input, flowId: id }).catch(() => undefined);
    void Promise.resolve()
      .then(async () => {
        if (!active) return;
        api = await environmentApi(environmentId);
        if (!active) return;
        const started = await api.sourceControl.signInStart(input);
        if (!active) return cancel(started.flowId);
        flowId = started.flowId;
        setPrompt(started);
        await api.sourceControl.signInWait({ ...input, flowId });
        flowId = null;
        if (active) complete.current();
      })
      .catch((error: unknown) => {
        if (active) {
          setFailure(error instanceof Error ? error.message : t("GitHub sign-in failed."));
        }
      });
    return () => {
      active = false;
      if (flowId !== null) void cancel(flowId);
    };
  }, [attempt, environmentId, t]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>{t("Sign in to GitHub")}</DialogTitle>
          <DialogDescription>
            {t("Use a device code to sign GitHub CLI in on this environment.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 px-5 pb-5">
          {failure ? (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          ) : prompt ? (
            <>
              <div className="flex items-center gap-3">
                <code className="select-all text-lg tracking-wide">{prompt.userCode}</code>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard.writeText(prompt.userCode).then(
                      () => setCopied(true),
                      () =>
                        toastManager.add({
                          type: "error",
                          title: t("Could not copy the device code"),
                        }),
                    );
                  }}
                >
                  {copied ? t("Copied") : t("Copy code")}
                </Button>
              </div>
              <p role="status" className="text-sm text-muted-foreground">
                {t("Enter this code on GitHub, then return here. Sign-in completes automatically.")}
              </p>
            </>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {t("Requesting a device code…")}
            </p>
          )}
          {!onUseTerminal && (
            <p className="text-sm text-muted-foreground">
              {renderMessageSlot(
                t("You can also run {command} in a terminal on this environment."),
                "command",
                <code>gh auth login</code>,
              )}
            </p>
          )}
        </div>
        <DialogFooter>
          {onUseTerminal && (
            <Button variant="ghost" onClick={onUseTerminal}>
              {t("Use terminal")}
            </Button>
          )}
          <Button variant="outline" onClick={onClose}>
            {t("Cancel")}
          </Button>
          {failure ? (
            <Button
              onClick={() => {
                setFailure(null);
                setPrompt(null);
                setCopied(false);
                setAttempt((value) => value + 1);
              }}
            >
              {t("Try again")}
            </Button>
          ) : prompt ? (
            <Button
              onClick={() => {
                void ensureNativeApi()
                  .shell.openExternal(prompt.verificationUri)
                  .catch(() => {
                    toastManager.add({
                      type: "error",
                      title: t("Could not open the GitHub device page"),
                    });
                  });
              }}
            >
              {t("Open GitHub")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
