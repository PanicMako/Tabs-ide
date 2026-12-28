import type {
  EnvironmentId,
  ProjectId,
  ThreadHandoffOption,
  ThreadHandoffOptionsResult,
} from "@tabs/contracts";
import { defaultHandoffTarget } from "@tabs/shared/threadHandoff";
import { useAtomValue } from "@effect/atom-react";
import { useEffect, useState } from "react";

import { useT } from "~/i18n/I18nProvider";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import {
  closeThreadHandoffDialog,
  fetchThreadHandoffOptions,
  startThreadHandoff,
  threadHandoffDialogAtom,
  type ThreadHandoffDialogTarget,
} from "~/state/threadHandoff";
import { useHandoffProject } from "./useHandoffProject";

interface ThreadHandoffDialogContentProps {
  readonly target: ThreadHandoffDialogTarget;
  readonly environmentId?: EnvironmentId;
  readonly initialOptions?: ThreadHandoffOptionsResult;
}

export function ThreadHandoffDialogBody({
  target,
  environmentId,
  initialOptions,
}: ThreadHandoffDialogContentProps) {
  const t = useT();
  const [loading, setLoading] = useState(initialOptions === undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [optionsResult, setOptionsResult] = useState<ThreadHandoffOptionsResult | null>(
    initialOptions ?? null,
  );
  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | undefined>(
    target.environmentId,
  );
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (initialOptions !== undefined) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void fetchThreadHandoffOptions(target.threadId, environmentId)
      .then((res) => {
        if (cancelled) return;
        setOptionsResult(res);
        const picked = defaultHandoffTarget(res.options, target.environmentId);
        if (picked !== undefined) {
          setSelectedEnvId(picked.environmentId);
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(
          error instanceof Error ? error.message : t("Could not load linked environments."),
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [environmentId, initialOptions, t, target.environmentId, target.threadId]);

  const options: ReadonlyArray<ThreadHandoffOption> = optionsResult?.options ?? [];
  const selectedOption = options.find((opt) => opt.environmentId === selectedEnvId);
  const {
    projectChoices,
    needsProjectSelection,
    selectedProjectId,
    setSelectedProjectId,
    effectiveProjectId,
    isProjectReady,
  } = useHandoffProject(selectedOption, target.projectId, optionsResult?.scratch === true);

  const handleConfirm = async () => {
    if (!selectedOption || !isProjectReady || submitting) return;
    setSubmitting(true);
    try {
      await startThreadHandoff(
        {
          threadId: target.threadId,
          environmentId: selectedOption.environmentId,
          ...(effectiveProjectId === undefined ? {} : { projectId: effectiveProjectId }),
          ...(target.turnItemId === undefined ? {} : { turnItemId: target.turnItemId }),
        },
        environmentId,
      );
      closeThreadHandoffDialog();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: t("Could not move thread"),
        description: error instanceof Error ? error.message : t("Try again in a moment."),
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("Continue on another machine")}</DialogTitle>
        <DialogDescription>
          {t("Move this thread's conversation and workspace changes to a linked environment.")}
        </DialogDescription>
      </DialogHeader>

      <DialogPanel className="space-y-4">
        {loading ? (
          <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
            <Spinner />
            <span>{t("Checking linked environments...")}</span>
          </div>
        ) : loadError !== null ? (
          <p className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {loadError}
          </p>
        ) : options.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("Link another machine in Settings -> Linked Environments to move threads there.")}
          </p>
        ) : (
          <div className="space-y-3">
            <RadioGroup
              value={selectedEnvId ?? ""}
              onValueChange={(value) => setSelectedEnvId(value as EnvironmentId)}
              className="space-y-2"
            >
              {options.map((opt) => {
                const disabled = opt.reason !== null;
                return (
                  <label
                    key={opt.environmentId}
                    className={`flex items-start gap-3 rounded-xl border px-3 py-2.5 text-sm transition-colors ${
                      disabled
                        ? "cursor-not-allowed border-border/50 opacity-60"
                        : selectedEnvId === opt.environmentId
                          ? "cursor-pointer border-foreground/30 bg-accent/40"
                          : "cursor-pointer border-border/70 hover:bg-accent/20"
                    }`}
                  >
                    <Radio value={opt.environmentId} disabled={disabled} className="mt-0.5" />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="font-medium text-foreground">{opt.label}</div>
                      {opt.reason !== null ? (
                        <div className="text-xs text-muted-foreground">{opt.reason}</div>
                      ) : optionsResult?.scratch ? (
                        <div className="text-xs text-muted-foreground">
                          {t("Creates a matching No project folder on this machine.")}
                        </div>
                      ) : opt.projectId !== null ? (
                        <div className="text-xs text-muted-foreground">
                          {t("Matched repository automatically")}
                        </div>
                      ) : (
                        <div className="text-xs text-muted-foreground">
                          {t("Select a destination project below")}
                        </div>
                      )}
                    </div>
                  </label>
                );
              })}
            </RadioGroup>

            {needsProjectSelection && projectChoices.length > 0 ? (
              <div className="space-y-1.5 pt-1">
                <span className="block text-xs font-medium text-muted-foreground">
                  {t("Destination project")}
                </span>
                <Select
                  value={selectedProjectId ?? ""}
                  onValueChange={(value) =>
                    setSelectedProjectId((value || undefined) as ProjectId | undefined)
                  }
                >
                  <SelectTrigger>
                    <SelectValue placeholder={t("Choose a project...")} />
                  </SelectTrigger>
                  <SelectPopup>
                    {projectChoices.map((choice) => (
                      <SelectItem key={choice.id} value={choice.id}>
                        {choice.title}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
          </div>
        )}
      </DialogPanel>

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          onClick={() => closeThreadHandoffDialog()}
          disabled={submitting}
        >
          {t("Cancel")}
        </Button>
        <Button
          type="button"
          onClick={() => void handleConfirm()}
          disabled={loading || !isProjectReady || submitting}
        >
          {submitting ? (
            <>
              <Spinner />
              <span>{t("Moving...")}</span>
            </>
          ) : (
            t("Move thread")
          )}
        </Button>
      </DialogFooter>
    </>
  );
}

export function ThreadHandoffDialogContent(props: ThreadHandoffDialogContentProps) {
  return (
    <DialogPopup>
      <ThreadHandoffDialogBody {...props} />
    </DialogPopup>
  );
}

export function ThreadHandoffDialog({ environmentId }: { readonly environmentId?: EnvironmentId }) {
  const target = useAtomValue(threadHandoffDialogAtom);
  if (target === null) return null;
  const effectiveSourceEnv = target.sourceEnvironmentId ?? environmentId;

  return (
    <Dialog open onOpenChange={(open) => (!open ? closeThreadHandoffDialog() : undefined)}>
      <ThreadHandoffDialogContent
        target={target}
        {...(effectiveSourceEnv === undefined ? {} : { environmentId: effectiveSourceEnv })}
      />
    </Dialog>
  );
}
