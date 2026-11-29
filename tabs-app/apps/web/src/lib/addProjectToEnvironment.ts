import { PROJECT_TRANSFER_MAX_SELECTION } from "@tabs/contracts";
import type {
  EnvironmentId,
  NativeApi,
  ProjectCloneStartResult,
  ProjectTransferSource,
  ProjectTransferSourceInput,
  ServerConfig,
} from "@tabs/contracts";

import {
  environmentApi,
  getPrimaryEnvironmentId,
  initializePrimaryEnvironmentApi,
} from "../connection/environmentApiRegistry";
import { listManualConnections } from "../connection/manualConnections";
import { newProjectId } from "./utils";
import {
  transferCloneUrls,
  type TransferCloneProtocol,
} from "../components/cloneRepositoryValidation";

export async function projectTransferEnvironments() {
  const primaryId = getPrimaryEnvironmentId() ?? (await initializePrimaryEnvironmentApi());
  const [saved, primaryApi] = await Promise.all([
    listManualConnections(),
    environmentApi(primaryId),
  ]);
  const { environment } = await primaryApi.server.getConfig();
  if (environment.environmentId !== primaryId) {
    throw new Error("The connected environment does not match the desktop environment.");
  }
  return [
    { environmentId: primaryId, label: environment.label },
    ...saved.filter((entry) => entry.environmentId !== primaryId),
  ];
}

export async function verifiedTransferEnvironment(
  expectedId: string,
): Promise<{ api: NativeApi; config: ServerConfig; environmentId: EnvironmentId }> {
  const primary = getPrimaryEnvironmentId() ?? (await initializePrimaryEnvironmentApi());
  if (
    expectedId !== primary &&
    !(await listManualConnections()).some((entry) => entry.environmentId === expectedId)
  ) {
    throw new Error("This environment is no longer in your connections.");
  }
  const api = await environmentApi(expectedId);
  const config = await api.server.getConfig();
  if (config.environment.environmentId !== expectedId) {
    throw new Error("The connected environment does not match the selected environment.");
  }
  if (config.environment.capabilities.projectTransfer !== true) {
    throw new Error("Update Tabs on this environment to transfer projects.");
  }
  return { api, config, environmentId: config.environment.environmentId };
}

function waitForClone(
  api: NativeApi["projects"],
  started: ProjectCloneStartResult,
  onProgress: (message: string) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | undefined;
    let finished = false;
    let seen = false;
    const complete = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      unsubscribe?.();
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(
      () =>
        complete(
          new Error("Lost clone progress before completion. Check the destination project."),
        ),
      15 * 60_000,
    );
    unsubscribe = api.onClones((clones) => {
      const clone = clones.find((entry) => entry.projectId === started.projectId);
      if (!clone) {
        if (seen) complete(new Error("The clone disappeared before it completed."));
        return;
      }
      seen = true;
      if (clone.destinationPath !== started.cwd || clone.remoteUrl !== started.remoteUrl) {
        complete(new Error("The clone no longer matches the requested destination."));
      } else if (clone.phase === "done") {
        complete();
      } else if (clone.phase !== "running") {
        complete(new Error(clone.error ?? "The clone was cancelled."));
      } else {
        onProgress("Cloning repository…");
      }
    }, complete);
    if (finished) unsubscribe();
  });
}

export async function addProjectToEnvironment(input: {
  source: ProjectTransferSourceInput;
  repository: ProjectTransferSource;
  targetId: string;
  protocol: TransferCloneProtocol | null;
  title: string;
  destinationPath: string;
  selectedPaths: readonly string[];
  onStarted: () => void;
  onProgress: (message: string) => void;
}): Promise<{
  project: { environmentId: EnvironmentId; projectId: ProjectCloneStartResult["projectId"] };
  failures: readonly string[];
}> {
  if (input.targetId === input.source.environmentId) {
    throw new Error("Choose a different environment.");
  }
  if (
    new Set(input.selectedPaths).size !== input.selectedPaths.length ||
    input.selectedPaths.length > PROJECT_TRANSFER_MAX_SELECTION
  ) {
    throw new Error("Reduce the selected files before starting the transfer.");
  }
  const [source, target] = await Promise.all([
    verifiedTransferEnvironment(input.source.environmentId),
    verifiedTransferEnvironment(input.targetId),
  ]);
  const latest = await source.api.projects.transferSource(input.source);
  if (
    latest.remoteUrl !== input.repository.remoteUrl ||
    latest.repositorySubdirectory !== input.repository.repositorySubdirectory
  ) {
    throw new Error("The source repository has changed. Reopen the transfer dialog to continue.");
  }

  const urls = transferCloneUrls(latest.remoteUrl);
  const remoteUrl = input.protocol ? urls[input.protocol] : urls.original;
  if (!remoteUrl) throw new Error("This clone protocol is unavailable for the source repository.");

  const selected: { relativePath: string; base64: string }[] = [];
  const failures: string[] = [];
  for (const relativePath of input.selectedPaths) {
    input.onProgress(`Reading ${relativePath}…`);
    try {
      const { base64 } = await source.api.projects.transferReadFile({
        ...input.source,
        relativePath,
      });
      selected.push({ relativePath, base64 });
    } catch (cause) {
      failures.push(
        `${relativePath} — Could not read from the source. ${transferErrorMessage(cause)}`,
      );
    }
  }

  const verifiedTarget = await verifiedTransferEnvironment(target.environmentId);
  input.onProgress("Starting clone…");
  const started = await verifiedTarget.api.projects.startClone({
    expectedEnvironmentId: verifiedTarget.environmentId,
    projectId: newProjectId(),
    title: input.title,
    createdAt: new Date().toISOString(),
    remoteUrl,
    destinationPath: input.destinationPath,
  });
  input.onStarted();
  await waitForClone(verifiedTarget.api.projects, started, input.onProgress);

  const project = { environmentId: verifiedTarget.environmentId, projectId: started.projectId };
  if (selected.length === 0) return { project, failures };
  const destination = await verifiedTransferEnvironment(verifiedTarget.environmentId).catch(
    (cause: unknown) => {
      for (const { relativePath } of selected) {
        failures.push(`${relativePath} — ${transferErrorMessage(cause)}`);
      }
      return null;
    },
  );
  if (!destination) return { project, failures };
  for (const { relativePath, base64 } of selected) {
    input.onProgress(`Copying ${relativePath}…`);
    try {
      await destination.api.projects.transferWriteFile({
        environmentId: destination.environmentId,
        projectId: started.projectId,
        workspaceRoot: started.cwd,
        relativePath: latest.repositorySubdirectory
          ? `${latest.repositorySubdirectory}/${relativePath}`
          : relativePath,
        base64,
      });
    } catch (cause) {
      failures.push(`${relativePath} — ${transferErrorMessage(cause)}`);
    }
  }
  return { project, failures };
}

export function transferErrorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : "The environment could not complete the request.";
}
