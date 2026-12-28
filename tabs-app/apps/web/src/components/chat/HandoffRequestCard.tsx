import type {
  EnvironmentId,
  ProjectId,
  ThreadHandoffOption,
  ThreadHandoffRequestRecord,
} from "@tabs/contracts";
import { useState } from "react";

import { useT } from "~/i18n/I18nProvider";
import {
  cancelThreadHandoff,
  openThreadHandoffDialog,
  startThreadHandoff,
} from "~/state/threadHandoff";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { useHandoffProject } from "./useHandoffProject";

export function HandoffRequestCard({
  request,
  option,
  isScratch = false,
  environmentId,
}: {
  readonly request: ThreadHandoffRequestRecord;
  readonly option?: ThreadHandoffOption;
  readonly isScratch?: boolean;
  readonly environmentId?: EnvironmentId;
}) {
  const t = useT();
  const [busy, setBusy] = useState<"accept" | "decline" | null>(null);
  const {
    projectChoices,
    needsProjectSelection,
    selectedProjectId,
    setSelectedProjectId,
    effectiveProjectId,
  } = useHandoffProject(option, request.projectId, isScratch);

  if (request.handoffStatus !== "pending") {
    const settledLabel =
      request.handoffStatus === "accepted"
        ? t("Move to {label} accepted", {
            label: request.acceptedLabel ?? request.label ?? t("linked environment"),
          })
        : request.handoffStatus === "declined"
          ? t("Stayed on this machine")
          : t("Move cancelled");

    return (
      <div className="flex items-center justify-between rounded-2xl border border-border/60 bg-card/60 px-3.5 py-2 text-xs text-muted-foreground">
        <span>{settledLabel}</span>
        {request.failure ? <span className="text-destructive">{request.failure}</span> : null}
      </div>
    );
  }

  const targetEnvId =
    request.acceptedEnvironmentId ?? request.environmentId ?? option?.environmentId;
  const targetLabel = request.label ?? option?.label ?? t("another machine");
  const canStartDirectly =
    targetEnvId !== undefined &&
    (isScratch ||
      request.projectId !== undefined ||
      effectiveProjectId !== undefined ||
      option?.projectId !== null);

  const handleAccept = async () => {
    if (busy !== null) return;
    if (!canStartDirectly || targetEnvId === undefined) {
      openThreadHandoffDialog({
        threadId: request.threadId,
        turnItemId: request.id,
        ...(environmentId === undefined ? {} : { sourceEnvironmentId: environmentId }),
        ...(targetEnvId === undefined ? {} : { environmentId: targetEnvId }),
      });
      return;
    }
    setBusy("accept");
    try {
      const resolvedProject = isScratch
        ? undefined
        : (effectiveProjectId ?? request.projectId ?? option?.projectId ?? undefined);
      await startThreadHandoff(
        {
          threadId: request.threadId,
          environmentId: targetEnvId,
          turnItemId: request.id,
          ...(resolvedProject === undefined ? {} : { projectId: resolvedProject }),
        },
        environmentId,
      );
    } catch (error) {
      toastManager.add({
        type: "error",
        title: t("Could not move thread"),
        description: error instanceof Error ? error.message : t("Try again in a moment."),
      });
    } finally {
      setBusy(null);
    }
  };

  const handleDecline = async () => {
    if (busy !== null) return;
    setBusy("decline");
    try {
      await cancelThreadHandoff(
        { threadId: request.threadId, turnItemId: request.id },
        environmentId,
      );
    } catch (error) {
      toastManager.add({
        type: "error",
        title: t("Could not decline move"),
        description: error instanceof Error ? error.message : t("Try again in a moment."),
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      role="region"
      aria-label={t("Thread handoff request")}
      className="space-y-3 rounded-2xl border border-border/70 bg-card p-3.5 text-sm"
    >
      <div className="space-y-1">
        <div className="font-medium text-foreground">
          {t("Continue this thread on {label}?", { label: targetLabel })}
        </div>
        {request.continuationPrompt ? (
          <div className="text-xs text-muted-foreground">{request.continuationPrompt}</div>
        ) : null}
      </div>

      {needsProjectSelection && projectChoices.length > 0 ? (
        <Select
          value={selectedProjectId ?? ""}
          onValueChange={(value) =>
            setSelectedProjectId((value || undefined) as ProjectId | undefined)
          }
        >
          <SelectTrigger>
            <SelectValue placeholder={t("Choose destination project...")} />
          </SelectTrigger>
          <SelectPopup>
            {projectChoices.map((choice) => (
              <SelectItem key={choice.id} value={choice.id}>
                {choice.title}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy !== null}
          onClick={() => void handleAccept()}
        >
          {busy === "accept" ? <Spinner /> : t("Move thread")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy !== null}
          onClick={() =>
            openThreadHandoffDialog({
              threadId: request.threadId,
              turnItemId: request.id,
              ...(environmentId === undefined ? {} : { sourceEnvironmentId: environmentId }),
              ...(targetEnvId === undefined ? {} : { environmentId: targetEnvId }),
            })
          }
        >
          {t("Choose destination...")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy !== null}
          onClick={() => void handleDecline()}
        >
          {t("Stay here")}
        </Button>
      </div>
    </div>
  );
}
