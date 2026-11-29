import {
  PROJECT_TRANSFER_MAX_FILE_BYTES,
  PROJECT_TRANSFER_MAX_SELECTION,
  type EnvironmentId,
  type ProjectIgnoredFilesResult,
  type ProjectTransferSource,
} from "@tabs/contracts";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { isElectron } from "../env";

import {
  addProjectToEnvironment,
  projectTransferEnvironments,
  transferErrorMessage,
  verifiedTransferEnvironment,
} from "../lib/addProjectToEnvironment";
import { openTransferredProject, selectedTransferDraft } from "../lib/openTransferredProject";
import { useT } from "../i18n/I18nProvider";
import type { Project } from "../types";
import {
  defaultCloneParent,
  suggestCloneDestination,
  transferCloneUrls,
  type TransferCloneProtocol,
} from "./cloneRepositoryValidation";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogDetails,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { SimpleSelect } from "./ui/simple-select";
import { toastManager } from "./ui/toast";
import "./dialog-parts.css";

export function AddProjectToEnvironmentButton({
  project,
  compact = false,
}: {
  project: Project;
  compact?: boolean;
}) {
  const t = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const [source, setSource] = useState<(Project & { environmentId: EnvironmentId }) | null>(null);
  if (!isElectron || !project.environmentId) return null;
  const environmentId = project.environmentId;
  return (
    <div>
      <Button
        ref={trigger}
        size={compact ? "xs" : "sm"}
        variant="outline"
        onClick={() => setSource({ ...project, environmentId })}
      >
        {compact ? t("Add to environment") : t("Add Project to Another Environment")}
      </Button>
      {source ? (
        <AddProjectToEnvironmentDialog
          project={source}
          restoreFocus={() => trigger.current}
          onClose={() => setSource(null)}
        />
      ) : null}
    </div>
  );
}

function AddProjectToEnvironmentDialog({
  project,
  restoreFocus,
  onClose,
}: {
  project: Project & { environmentId: EnvironmentId };
  restoreFocus: () => HTMLElement | null;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const router = useRouter();
  const source = useMemo(
    () => ({ environmentId: project.environmentId, projectId: project.id }),
    [project.environmentId, project.id],
  );
  const [repository, setRepository] = useState<ProjectTransferSource | null>(null);
  const [environments, setEnvironments] = useState<Awaited<
    ReturnType<typeof projectTransferEnvironments>
  > | null>(null);
  const [targetId, setTargetId] = useState("");
  const [checkedTargetId, setCheckedTargetId] = useState("");
  const [destination, setDestination] = useState("");
  const [protocolOverride, setProtocolOverride] = useState<TransferCloneProtocol | null>(null);
  const cloneUrls = transferCloneUrls(repository?.remoteUrl ?? "");
  const protocol = protocolOverride ?? cloneUrls.protocol;
  const cloneUrl = protocol ? cloneUrls[protocol] : cloneUrls.original;
  const [showFiles, setShowFiles] = useState(false);
  const [query, setQuery] = useState("");
  const [files, setFiles] = useState<ProjectIgnoredFilesResult | null>(null);
  const [fileError, setFileError] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [connectionError, setConnectionError] = useState("");
  const [targetError, setTargetError] = useState("");
  const [transferError, setTransferError] = useState("");
  const [progress, setProgress] = useState("");
  const [started, setStarted] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof addProjectToEnvironment>> | null>(
    null,
  );
  const submittedDraft = useRef<ReturnType<typeof selectedTransferDraft>>(null);
  const busy = progress !== "";

  useEffect(() => {
    let stale = false;
    void Promise.all([
      projectTransferEnvironments(),
      verifiedTransferEnvironment(source.environmentId).then(({ api }) =>
        api.projects.transferSource(source),
      ),
    ]).then(
      ([connections, sourceRepository]) => {
        if (stale) return;
        const targets = connections.filter(
          (target) => target.environmentId !== source.environmentId,
        );
        setEnvironments(targets);
        setTargetId(targets[0]?.environmentId ?? "");
        setRepository(sourceRepository);
      },
      (error: unknown) => {
        if (!stale) setConnectionError(transferErrorMessage(error));
      },
    );
    return () => {
      stale = true;
    };
  }, [source]);

  useEffect(() => {
    if (!targetId || !repository) return;
    let stale = false;
    void verifiedTransferEnvironment(targetId).then(
      ({ config }) => {
        if (stale) return;
        setDestination(
          suggestCloneDestination(
            defaultCloneParent(config.settings.addProjectBaseDirectory),
            repository.remoteUrl,
            config.settings.ghqCloneLayout,
          ),
        );
        setCheckedTargetId(targetId);
      },
      (error: unknown) => {
        if (!stale) setTargetError(transferErrorMessage(error));
      },
    );
    return () => {
      stale = true;
    };
  }, [repository, targetId]);

  useEffect(() => {
    if (!showFiles) return;
    let stale = false;
    const timer = setTimeout(
      () => {
        void verifiedTransferEnvironment(source.environmentId)
          .then(({ api }) => api.projects.listIgnoredFiles({ ...source, query }))
          .then(
            (result) => {
              if (!stale) setFiles(result);
            },
            (error: unknown) => {
              if (!stale) setFileError(transferErrorMessage(error));
            },
          );
      },
      query ? 200 : 0,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [query, showFiles, source]);

  const openDestination = async (
    completed: Awaited<ReturnType<typeof addProjectToEnvironment>>,
  ) => {
    setTransferError("");
    setProgress(t("Opening the destination project…"));
    try {
      const { keptSourceDraft } = await openTransferredProject({
        source,
        destination: completed.project,
        selected: submittedDraft.current,
        pathname: () => router.state.location.pathname,
        navigate: (target) => router.navigate(target),
      });
      if (completed.failures.length > 0) {
        toastManager.add({
          type: "warning",
          title: t("Project cloned. Some selected files could not be copied."),
          description: completed.failures.join("\n"),
          timeout: 0,
          data: { dismissAfterVisibleMs: 0 },
        });
      } else {
        toastManager.add({
          type: "success",
          title: t("Project added to the destination environment."),
        });
      }
      if (keptSourceDraft) {
        toastManager.add({
          type: "info",
          title: t("The draft was kept in the source project."),
        });
      }
      onClose();
    } catch (error) {
      setTransferError(transferErrorMessage(error));
    } finally {
      setProgress("");
    }
  };

  const submit = async () => {
    if (
      !repository ||
      !targetId ||
      checkedTargetId !== targetId ||
      !destination.trim() ||
      !cloneUrl ||
      busy ||
      started
    )
      return;
    setTransferError("");
    setProgress(t("Preparing transfer…"));
    submittedDraft.current = selectedTransferDraft(source, router.state.location.pathname);
    try {
      const completed = await addProjectToEnvironment({
        source,
        repository,
        targetId,
        protocol,
        title: project.title ?? project.name,
        destinationPath: destination.trim(),
        selectedPaths: [...selected],
        onStarted: () => setStarted(true),
        onProgress: setProgress,
      });
      setResult(completed);
      await openDestination(completed);
    } catch (error) {
      setTransferError(transferErrorMessage(error));
    } finally {
      setProgress("");
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-lg" showCloseButton={!busy} finalFocus={restoreFocus}>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("Add Project to Another Environment")}</DialogTitle>
            <DialogDescription>
              {t(
                "Clone the Git repository for {project}. You can also select ignored files from the source workspace.",
                { project: project.name },
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel className="space-y-4">
            {connectionError ? (
              <div role="alert" className="dlg-state" data-tone="error">
                <p className="dlg-state-title">{t("Could not reach your environments")}</p>
                <p className="dlg-state-line">{connectionError}</p>
              </div>
            ) : null}
            {!environments && !connectionError ? (
              <div role="status" className="dlg-state">
                <p className="dlg-state-title">{t("Checking connections…")}</p>
              </div>
            ) : null}
            {environments?.length === 0 ? (
              <div role="status" className="dlg-state">
                <p className="dlg-state-title">{t("No other environment")}</p>
                <p className="dlg-state-line">
                  {t("Add another environment in Connections settings to transfer this project.")}
                </p>
              </div>
            ) : null}
            {environments && environments.length > 0 && result === null ? (
              <>
                <div className="space-y-1.5">
                  <div className="dlg-label">{t("Destination environment")}</div>
                  <SimpleSelect
                    aria-label={t("Destination environment")}
                    className="w-full"
                    disabled={busy || started}
                    value={targetId}
                    options={environments.map(({ environmentId, label }) => ({
                      value: environmentId,
                      label,
                    }))}
                    onValueChange={(value) => {
                      if (value === targetId) return;
                      setTargetError("");
                      setCheckedTargetId("");
                      setDestination("");
                      setTargetId(value);
                    }}
                  />
                </div>
                {targetError ? (
                  <p role="alert" className="dlg-state-line text-destructive-foreground">
                    {targetError}
                  </p>
                ) : null}
                {targetId && !checkedTargetId && !targetError ? (
                  <p role="status" className="dlg-state-line">
                    {t("Checking the destination environment…")}
                  </p>
                ) : null}
                <div className="space-y-1.5">
                  {cloneUrls.ssh && cloneUrls.https ? (
                    <>
                      <div className="dlg-label">{t("Clone protocol")}</div>
                      <SimpleSelect
                        aria-label={t("Clone protocol")}
                        disabled={busy || started}
                        value={protocol ?? ""}
                        options={[
                          { value: "ssh", label: "SSH" },
                          { value: "https", label: "HTTPS" },
                        ]}
                        onValueChange={(value) => {
                          if (value === "ssh" || value === "https") setProtocolOverride(value);
                        }}
                      />
                    </>
                  ) : null}
                  {cloneUrl ? (
                    <p className="dlg-mono break-all text-muted-foreground">{cloneUrl}</p>
                  ) : null}
                </div>
                <div className="space-y-1.5">
                  <label htmlFor={`${id}-path`} className="dlg-label">
                    {t("Clone destination folder")}
                  </label>
                  <Input
                    id={`${id}-path`}
                    disabled={busy || started || checkedTargetId !== targetId}
                    value={destination}
                    onChange={(event) => setDestination(event.target.value)}
                  />
                </div>
                {!showFiles ? (
                  <Button
                    type="button"
                    variant="ghost"
                    className="-ms-2 self-start"
                    disabled={busy || started}
                    onClick={() => setShowFiles(true)}
                  >
                    {t("Choose Git-ignored files")}
                  </Button>
                ) : (
                  <fieldset className="min-w-0 space-y-2" disabled={busy || started}>
                    <legend className="dlg-label">{t("Git-ignored files")}</legend>
                    <p className="dlg-state-line">
                      {t(
                        "Only select files you want to send to this environment. Files can contain secrets. Choose up to {limit} files, 1 MiB each.",
                        { limit: PROJECT_TRANSFER_MAX_SELECTION },
                      )}
                    </p>
                    <Input
                      aria-label={t("Search Git-ignored files")}
                      placeholder={t("Search Git-ignored files")}
                      value={query}
                      maxLength={250}
                      onChange={(event) => {
                        setFileError("");
                        setFiles(null);
                        setQuery(event.target.value);
                      }}
                    />
                    {fileError ? (
                      <p role="alert" className="dlg-state-line text-destructive-foreground">
                        {fileError}
                      </p>
                    ) : null}
                    <p role="status" className="dlg-state-line">
                      {!files && !fileError ? t("Looking for ignored files…") : null}
                      {files?.truncated
                        ? t("Only the first 200 matches are shown. Search to narrow the list.")
                        : null}
                      {files && files.files.length === 0 ? t("No matching ignored files.") : null}
                    </p>
                    {files && files.files.length > 0 ? (
                      <ul className="dlg-list max-h-44 overflow-y-auto">
                        {files.files.map((file) => {
                          const tooLarge = file.byteLength > PROJECT_TRANSFER_MAX_FILE_BYTES;
                          const checked = selected.has(file.path);
                          return (
                            <li
                              key={file.path}
                              className="border-b border-border/50 last:border-b-0"
                            >
                              <label className="dlg-mono flex min-w-0 items-start gap-2.5 py-1.5">
                                <Checkbox
                                  checked={checked}
                                  disabled={
                                    busy ||
                                    started ||
                                    tooLarge ||
                                    (!checked && selected.size >= PROJECT_TRANSFER_MAX_SELECTION)
                                  }
                                  onCheckedChange={(value) =>
                                    setSelected((previous) => {
                                      const next = new Set(previous);
                                      if (value && next.size < PROJECT_TRANSFER_MAX_SELECTION)
                                        next.add(file.path);
                                      if (!value) next.delete(file.path);
                                      return next;
                                    })
                                  }
                                />
                                <span className="min-w-0 break-all">{file.path}</span>
                                {tooLarge ? (
                                  <span className="shrink-0 text-xs text-muted-foreground">
                                    {t("Over 1 MiB")}
                                  </span>
                                ) : null}
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                    {selected.size > 0 ? (
                      <DialogDetails title={t("{count} selected files", { count: selected.size })}>
                        <ul className="scrollbar-themed max-h-28 overflow-y-auto">
                          {[...selected].map((path) => (
                            <li
                              key={path}
                              className="flex min-w-0 items-center justify-between gap-2"
                            >
                              <span className="dlg-mono break-all">{path}</span>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                aria-label={t("Remove {path} from selection", { path })}
                                onClick={() =>
                                  setSelected(
                                    (previous) =>
                                      new Set([...previous].filter((item) => item !== path)),
                                  )
                                }
                              >
                                {t("Remove")}
                              </Button>
                            </li>
                          ))}
                        </ul>
                      </DialogDetails>
                    ) : null}
                  </fieldset>
                )}
              </>
            ) : null}
            {progress ? (
              <p role="status" className="dlg-state-line break-all text-foreground">
                {progress}
              </p>
            ) : null}
            {transferError ? (
              <p role="alert" className="dlg-state-line text-destructive-foreground">
                {transferError}
              </p>
            ) : null}
            {result?.failures.length === 0 ? (
              <p role="status" className="dlg-state-title">
                {t("Project added to the destination environment.")}
              </p>
            ) : null}
            {result && result.failures.length > 0 ? (
              <div role="alert" className="space-y-2 text-sm">
                <p>{t("The project was cloned, but some selected files could not be copied.")}</p>
                <ul className="list-disc space-y-1 ps-5">
                  {result.failures.map((failure) => (
                    <li key={failure} className="break-all">
                      {failure}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
              {started || connectionError || environments?.length === 0 ? t("Close") : t("Cancel")}
            </Button>
            {!started && repository ? (
              <Button
                type="submit"
                disabled={busy || !checkedTargetId || !destination.trim() || !cloneUrl}
              >
                {t("Add project")}
              </Button>
            ) : null}
            {result && !busy ? (
              <Button type="button" onClick={() => void openDestination(result)}>
                {t("Open project")}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
