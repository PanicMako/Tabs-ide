import type {
  GitListBranchesResult,
  GitStatusResult,
  SourceControlCloneProtocol,
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
  SourceControlRepositoryVisibility,
} from "@tabs/contracts";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { Option } from "effect";
import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";

import { openLink } from "../browserLinkTarget";
import { environmentApi } from "../connection/environmentApiRegistry";
import { invalidateGitQueries } from "../lib/gitReactQuery";
import {
  useSourceControlDiscovery,
  useSourceControlEnvironmentConfig,
} from "../lib/sourceControlReactQuery";
import { useServerConfig } from "../state/settings";
import { refreshVcs } from "../state/vcs";
import {
  executePublishRepository,
  offeredPublishProviders,
  publishableBranch,
  publishRepositoryPathHint,
  PublishRequestError,
  selectPublishProviders,
  validatePublishFields,
  type OfferedProviders,
  type PublishProvider,
  type PublishTarget,
} from "./PublishRepositoryDialog.logic";
import { Button } from "./ui/button";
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

const publishKey = (environmentId: string | undefined, cwd: string | null) =>
  ["publish-repository", environmentId ?? null, cwd] as const;
const activePublishes = new Set<string>();
const labelClass = "dlg-label block space-y-1.5";

export function usePublishRepositoryTarget(
  environmentId: string | undefined,
  cwd: string | null,
  status: GitStatusResult | null,
  branches: GitListBranchesResult | null,
) {
  const primaryConfig = useServerConfig();
  const config = useSourceControlEnvironmentConfig(environmentId ?? null, primaryConfig);
  const owner = environmentId ?? primaryConfig?.environment.environmentId;
  const offered = config?.settings.offeredSourceControlProviders;
  const pending = useIsMutating({ mutationKey: publishKey(owner, cwd) }) > 0;
  const branch = publishableBranch(cwd, status, branches);
  const target: PublishTarget | null =
    cwd && branch && offeredPublishProviders(offered).length > 0
      ? { cwd, branch, environmentId: owner }
      : null;
  return { target, environmentId: owner, offered, pending };
}

type PublishFields = Omit<SourceControlPublishRepositoryInput, "cwd" | "expectedBranch">;

function describeResult(result: SourceControlPublishRepositoryResult): string {
  return result.status === "pushed"
    ? `Pushed ${result.branch} to ${result.repository.nameWithOwner}.`
    : `Added remote ${result.remoteName} for ${result.repository.nameWithOwner}. Make your first commit, then use Push.`;
}

export function PublishRepositoryDialog({
  target,
  offered,
  finalFocus,
  onClose,
}: {
  target: PublishTarget;
  offered: OfferedProviders;
  finalFocus: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const { cwd, branch, environmentId } = target;
  const queryClient = useQueryClient();
  const discovery = useSourceControlDiscovery(environmentId);
  const [selected, setSelected] = useState<PublishProvider | null>(null);
  const [repositoryDraft, setRepositoryDraft] = useState<{
    provider: PublishProvider;
    value: string;
  } | null>(null);
  const [visibility, setVisibility] = useState<SourceControlRepositoryVisibility>("private");
  const [remote, setRemote] = useState("origin");
  const [protocol, setProtocol] = useState<SourceControlCloneProtocol>("ssh");
  const [attempted, setAttempted] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const visible = useRef(true);
  const composing = useRef(false);
  const fieldIds = useId();
  const summary = useRef<HTMLParagraphElement>(null);
  const repoInput = useRef<HTMLInputElement>(null);
  const remoteInput = useRef<HTMLInputElement>(null);
  const mutationKey = publishKey(environmentId, cwd);
  const mutation = useMutation({
    mutationKey,
    retry: false,
    networkMode: "always",
    mutationFn: async (fields: PublishFields) =>
      executePublishRepository(await environmentApi(environmentId), target, fields),
  });

  useEffect(() => {
    visible.current = true;
    return () => {
      visible.current = false;
    };
  }, []);

  const { options, selection } = selectPublishProviders(
    discovery.data?.sourceControlProviders ?? [],
    offered,
    selected,
  );
  const provider = selection?.kind;
  const account = selection ? Option.getOrNull(selection.auth.account) : null;
  const repository =
    repositoryDraft && repositoryDraft.provider === provider
      ? repositoryDraft.value
      : account && provider !== "azure-devops" && provider !== "bitbucket"
        ? `${account}/`
        : "";
  const errors = provider ? validatePublishFields(provider, repository, remote) : null;
  const orgVisibility = provider === "azure-devops";
  const privateOnly = provider === "cursor-origin";
  const httpsOnly = privateOnly || provider === "tanstack-source";
  const result = mutation.data;
  const failure = mutation.error;
  const finalFailure = failure instanceof PublishRequestError && failure.stage !== "validate";
  const outcome = Boolean(result || finalFailure);
  useEffect(() => {
    if (outcome) summary.current?.focus();
  }, [outcome]);

  function close() {
    visible.current = false;
    onClose();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (composing.current || !provider || !errors || discovery.isError || outcome) return;
    setAttempted(true);
    if (errors.repositoryError || errors.remoteError) {
      if (errors.repositoryError) {
        repoInput.current?.focus();
      } else {
        setAdvancedOpen(true);
        requestAnimationFrame(() => remoteInput.current?.focus());
      }
      return;
    }

    const activeKey = JSON.stringify(mutationKey);
    if (activePublishes.has(activeKey)) return;
    activePublishes.add(activeKey);
    const toastId = toastManager.add({
      type: "loading",
      title: "Publishing repository...",
      timeout: 0,
    });
    try {
      const published = await mutation.mutateAsync({
        provider,
        repository: repository.trim(),
        visibility: orgVisibility || privateOnly ? "private" : visibility,
        remoteName: remote.trim() || "origin",
        protocol: httpsOnly ? "https" : protocol,
      });
      if (!visible.current) {
        toastManager.update(toastId, {
          type: "success",
          title: published.status === "pushed" ? "Repository published" : "Remote added",
          description: describeResult(published),
          timeout: 7000,
        });
      }
    } catch (error) {
      if (!visible.current) {
        toastManager.update(toastId, {
          type: "error",
          title:
            error instanceof PublishRequestError && error.stage === "created"
              ? "Repository created"
              : "Publish failed",
          description: error instanceof Error ? error.message : "The publish request failed.",
          timeout: 10000,
        });
      }
    } finally {
      if (visible.current) toastManager.close(toastId);
      activePublishes.delete(activeKey);
      void invalidateGitQueries(queryClient);
      void refreshVcs(cwd, environmentId);
    }
  }

  const formId = `${fieldIds}-form`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup finalFocus={finalFocus}>
        <DialogHeader>
          <DialogTitle>Publish repository</DialogTitle>
          <DialogDescription>
            Create a remote repository and push committed changes on <strong>{branch}</strong>.
          </DialogDescription>
          <p className="dlg-mono break-all pt-1 text-muted-foreground">{cwd}</p>
        </DialogHeader>
        <DialogPanel>
          {outcome ? (
            <div className="space-y-3">
              <p ref={summary} tabIndex={-1} className="dlg-state-title outline-none">
                {result?.status === "pushed"
                  ? "Repository published"
                  : result?.status === "remote_added"
                    ? "Remote added"
                    : failure instanceof PublishRequestError && failure.stage === "created"
                      ? "Repository created"
                      : "Publish failed"}
              </p>
              <p className="dlg-state-line break-words">
                {result ? describeResult(result) : failure?.message}
              </p>
              {result && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    void openLink(result.repository.url).catch(() =>
                      setLinkError("Unable to open the repository link."),
                    );
                  }}
                >
                  Open repository
                </Button>
              )}
              {linkError && (
                <p role="alert" className="dlg-state-line text-destructive-foreground">
                  {linkError}
                </p>
              )}
            </div>
          ) : (
            <form
              id={formId}
              noValidate
              onSubmit={(event) => void submit(event)}
              className="space-y-4"
            >
              {discovery.isPending ? (
                <div role="status" className="dlg-state">
                  <p className="dlg-state-title">Checking providers</p>
                  <p className="dlg-state-line">
                    Looking for GitHub, GitLab and others on this environment.
                  </p>
                </div>
              ) : discovery.isError ? (
                <div role="alert" className="dlg-state" data-tone="error">
                  <p className="dlg-state-title">Could not check providers</p>
                  <p className="dlg-state-line">This environment did not answer. Try again.</p>
                  <Button
                    type="button"
                    variant="outline"
                    className="dlg-state-action"
                    onClick={() => void discovery.refetch()}
                    disabled={discovery.isFetching}
                  >
                    Retry provider check
                  </Button>
                </div>
              ) : (
                <>
                  {options.length > 0 && (
                    <div className={labelClass}>
                      <span>Provider</span>
                      <SimpleSelect
                        aria-label="Provider"
                        value={provider ?? ""}
                        placeholder="Choose a provider"
                        onValueChange={(value) => {
                          const next = options.find((item) => item.kind === value);
                          if (next?.ready) setSelected(next.kind);
                        }}
                        options={options.map((item) => ({
                          value: item.kind,
                          label: item.ready ? item.label : `${item.label} (setup required)`,
                          disabled: !item.ready,
                        }))}
                        disabled={mutation.isPending || !provider}
                        className="w-full"
                      />
                    </div>
                  )}
                  {options.some((item) => !item.ready) && (
                    <div className="dlg-state-line space-y-1">
                      {options
                        .filter((item) => !item.ready)
                        .map((item) => (
                          <p key={item.kind}>
                            <strong>{item.label}</strong> {item.hint}
                          </p>
                        ))}
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => void discovery.refetch()}
                        disabled={discovery.isFetching || mutation.isPending}
                      >
                        Check again
                      </Button>
                    </div>
                  )}
                  {options.length === 0 && (
                    <div role="status" className="dlg-state">
                      <p className="dlg-state-title">No publishing providers</p>
                      <p className="dlg-state-line">
                        This environment offers no supported publishing providers.
                      </p>
                    </div>
                  )}
                </>
              )}
              {provider && !discovery.isError && (
                <fieldset disabled={mutation.isPending} className="min-w-0 space-y-4">
                  <label className={labelClass}>
                    <span>Repository path</span>
                    <Input
                      ref={repoInput}
                      value={repository}
                      placeholder={publishRepositoryPathHint(provider)}
                      onChange={(event) =>
                        setRepositoryDraft({ provider, value: event.target.value })
                      }
                      onCompositionStart={() => {
                        composing.current = true;
                      }}
                      onCompositionEnd={() => {
                        composing.current = false;
                      }}
                      onKeyDown={(event) => {
                        if (
                          event.key === "Enter" &&
                          (event.nativeEvent.isComposing ||
                            composing.current ||
                            event.keyCode === 229)
                        ) {
                          event.preventDefault();
                        }
                      }}
                      aria-invalid={attempted && !!errors?.repositoryError}
                      aria-describedby={
                        attempted && errors?.repositoryError
                          ? `${fieldIds}-repository-error`
                          : undefined
                      }
                    />
                  </label>
                  {attempted && errors?.repositoryError && (
                    <p
                      id={`${fieldIds}-repository-error`}
                      role="alert"
                      className="dlg-state-line text-destructive-foreground"
                    >
                      {errors.repositoryError}
                    </p>
                  )}
                  {orgVisibility || privateOnly ? (
                    <p className="dlg-state-line">
                      {orgVisibility
                        ? "Visibility follows the Azure DevOps project settings."
                        : "Cursor Origin repositories are private."}
                    </p>
                  ) : (
                    <div className={labelClass}>
                      <span>Visibility</span>
                      <SimpleSelect
                        aria-label="Visibility"
                        value={visibility}
                        onValueChange={(value) =>
                          setVisibility(value === "public" ? "public" : "private")
                        }
                        options={[
                          { value: "private", label: "Private" },
                          { value: "public", label: "Public" },
                        ]}
                        disabled={mutation.isPending}
                        className="w-full"
                      />
                    </div>
                  )}
                  <DialogDetails
                    title="Advanced"
                    open={advancedOpen}
                    onOpenChange={setAdvancedOpen}
                  >
                    <label className={labelClass}>
                      <span>Remote name</span>
                      <Input
                        ref={remoteInput}
                        value={remote}
                        onChange={(event) => setRemote(event.target.value)}
                        placeholder="origin"
                        aria-invalid={attempted && !!errors?.remoteError}
                        aria-describedby={
                          attempted && errors?.remoteError ? `${fieldIds}-remote-error` : undefined
                        }
                      />
                    </label>
                    {attempted && errors?.remoteError && (
                      <p
                        id={`${fieldIds}-remote-error`}
                        role="alert"
                        className="dlg-state-line text-destructive-foreground"
                      >
                        {errors.remoteError}
                      </p>
                    )}
                    {!httpsOnly && (
                      <div className={labelClass}>
                        <span>Git protocol</span>
                        <SimpleSelect
                          aria-label="Git protocol"
                          value={protocol}
                          onValueChange={(value) =>
                            setProtocol(value === "https" ? "https" : "ssh")
                          }
                          options={[
                            { value: "ssh", label: "SSH" },
                            { value: "https", label: "HTTPS" },
                          ]}
                          disabled={mutation.isPending}
                          className="w-full"
                        />
                      </div>
                    )}
                  </DialogDetails>
                </fieldset>
              )}
              {mutation.isPending && (
                <p role="status" className="dlg-state-line">
                  Publishing to {selection?.label ?? "the provider"}... You can close this dialog
                  while it runs.
                </p>
              )}
              {failure && (
                <p role="alert" className="dlg-state-line text-destructive-foreground">
                  {failure.message}
                </p>
              )}
            </form>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>
            {outcome ? "Done" : mutation.isPending ? "Close" : "Cancel"}
          </Button>
          {!outcome && (
            <Button
              type="submit"
              form={formId}
              disabled={!provider || discovery.isError || mutation.isPending}
            >
              {mutation.isPending ? "Publishing..." : "Publish"}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
