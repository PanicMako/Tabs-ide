import { EnvironmentId, ProjectId, ThreadId } from "@tabs/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const connection = vi.hoisted(() => ({
  environmentApi: vi.fn(),
  getPrimaryEnvironmentId: vi.fn(),
  listManualConnections: vi.fn(),
}));

vi.mock("../connection/environmentApiRegistry", () => connection);
vi.mock("../connection/manualConnections", () => connection);
vi.mock("./utils", async (importOriginal) => {
  const { ProjectId, ThreadId } = await import("@tabs/contracts");
  return {
    ...(await importOriginal<typeof import("./utils")>()),
    newProjectId: () => ProjectId.make("new-project"),
    newThreadId: () => ThreadId.make("new-thread"),
  };
});

import { addProjectToEnvironment, verifiedTransferEnvironment } from "./addProjectToEnvironment";
import { transferCloneUrls } from "../components/cloneRepositoryValidation";
import { useComposerDraftStore } from "../composerDraftStore";
import { appAtomRegistry } from "../state/atomRegistry";
import { createScopedComposerDraftActions, scopedComposerThreadId } from "../state/composerDrafts";
import { readModelStateAtom } from "../state/readModel";
import { useWorkspaceShellStore } from "../workspaceShellStore";
import { openTransferredProject, selectedTransferDraft } from "./openTransferredProject";

const source = {
  environmentId: EnvironmentId.make("source"),
  projectId: ProjectId.make("project"),
};
const targetId = EnvironmentId.make("target");
const repository = { remoteUrl: "https://example.test/repo.git", repositorySubdirectory: "app" };
const started = {
  projectId: ProjectId.make("new-project"),
  cwd: "/projects/repo",
  remoteUrl: repository.remoteUrl,
};
const config = (environmentId: EnvironmentId) => ({
  environment: { environmentId, capabilities: { projectTransfer: true } },
});

beforeEach(() => {
  vi.resetAllMocks();
  connection.getPrimaryEnvironmentId.mockReturnValue(source.environmentId);
  connection.listManualConnections.mockResolvedValue([
    { environmentId: targetId, label: "Target" },
  ]);
});

describe("project transfer", () => {
  it("rejects a removed connection and a connection with a different identity", async () => {
    await expect(verifiedTransferEnvironment("removed")).rejects.toThrow(
      /no longer in your connections/,
    );
    expect(connection.environmentApi).not.toHaveBeenCalled();
    connection.environmentApi.mockResolvedValue({
      server: { getConfig: async () => config(EnvironmentId.make("other")) },
    });
    await expect(verifiedTransferEnvironment(targetId)).rejects.toThrow(/does not match/);
  });

  it("offers SSH and HTTPS when conversion preserves the repository address", () => {
    expect(
      transferCloneUrls("https://user:secret@bitbucket.org/org/repo.git?token=secret#ref"),
    ).toEqual({
      original: "https://bitbucket.org/org/repo.git",
      protocol: "https",
      ssh: "git@ssh.bitbucket.org:org/repo.git",
      https: "https://bitbucket.org/org/repo.git",
    });
    expect(transferCloneUrls("git@ssh.dev.azure.com:v3/org/team/repo").https).toBe(
      "https://dev.azure.com/org/team/_git/repo",
    );
    expect(transferCloneUrls("ssh://git:secret@example.test:2222/org/repo.git")).toMatchObject({
      ssh: "ssh://git@example.test:2222/org/repo.git",
      https: null,
    });
    expect(transferCloneUrls("https://example.test/org/repo%0a.git").ssh).toBeNull();
    expect(transferCloneUrls("git@example.test:~/repo.git").https).toBeNull();
    expect(transferCloneUrls("file:///source/repo").original).toBe("");
  });

  it("reads only selected files and copies into the registered clone after completion", async () => {
    const operations: string[] = [];
    const read = vi.fn(async ({ relativePath }: { relativePath: string }) => {
      operations.push("read");
      if (relativePath === "missing.local") throw new Error("File removed");
      return { base64: "AA==" };
    });
    const clone = {
      ...started,
      projectId: ProjectId.make("reused-project"),
      remoteUrl: "git@example.test:repo.git",
    };
    const write = vi.fn(async () => {
      operations.push("write");
      throw new Error("Already exists");
    });
    const unsubscribe = vi.fn();
    connection.environmentApi.mockImplementation(async (environmentId) => ({
      server: { getConfig: async () => config(environmentId) },
      projects:
        environmentId === source.environmentId
          ? {
              transferSource: async () => repository,
              transferReadFile: read,
            }
          : {
              startClone: async (input: { remoteUrl: string; expectedEnvironmentId: string }) => {
                operations.push("clone");
                expect(input.remoteUrl).toBe(clone.remoteUrl);
                expect(input.expectedEnvironmentId).toBe(targetId);
                return clone;
              },
              onClones: (receive: (event: unknown) => void) => {
                operations.push("wait");
                receive([{ ...clone, destinationPath: clone.cwd, phase: "done" }]);
                return unsubscribe;
              },
              transferWriteFile: write,
            },
    }));
    const result = await addProjectToEnvironment({
      source,
      repository,
      targetId,
      protocol: "ssh",
      title: "Project",
      destinationPath: "~/repo",
      selectedPaths: ["missing.local", "secret.local"],
      onStarted: () => {},
      onProgress: () => {},
    });
    expect(operations).toEqual(["read", "read", "clone", "wait", "write"]);
    expect(read.mock.calls).toEqual([
      [{ ...source, relativePath: "missing.local" }],
      [{ ...source, relativePath: "secret.local" }],
    ]);
    expect(write.mock.calls).toEqual([
      [
        {
          environmentId: targetId,
          projectId: clone.projectId,
          workspaceRoot: clone.cwd,
          relativePath: "app/secret.local",
          base64: "AA==",
        },
      ],
    ]);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(result).toEqual({
      project: { environmentId: targetId, projectId: clone.projectId },
      failures: [
        "missing.local — Could not read from the source. File removed",
        "secret.local — Already exists",
      ],
    });
  });
});

describe("opening the transferred project", () => {
  const destination = { projectId: started.projectId, environmentId: targetId };
  const sourceThreadId = ThreadId.make("source-thread");
  const sourceActions = createScopedComposerDraftActions(source.environmentId);
  const targetActions = createScopedComposerDraftActions(targetId);
  const nextThreadId = ThreadId.make("new-thread");
  const targetThreadKey = scopedComposerThreadId(targetId, nextThreadId);

  const selectSourceDraft = () => {
    useWorkspaceShellStore
      .getState()
      .openProjectSurface(source.projectId, "agents", sourceThreadId);
    return selectedTransferDraft(source, "/settings");
  };

  beforeEach(() => {
    useComposerDraftStore.setState({
      draftsByThreadId: {},
      draftThreadsByThreadId: {},
      projectDraftThreadIdByProjectId: {},
    });
    appAtomRegistry.set(readModelStateAtom, {
      ...appAtomRegistry.get(readModelStateAtom),
      projects: [
        {
          id: destination.projectId,
          environmentId: targetId,
          cwd: started.cwd,
          name: "Destination",
          defaultModelSelection: null,
          expanded: false,
          scripts: [],
        },
      ],
      threads: [],
    });
    sourceActions.setProjectDraftThreadId(source.projectId, sourceThreadId, {
      branch: "source-only",
      worktreePath: "/source/worktree",
    });
    sourceActions.setPrompt(sourceThreadId, "Draft text");
  });

  it("opens the destination using the workspace shell and moves the current draft with portable attachments", async () => {
    const selected = selectSourceDraft();
    const image = {
      type: "image" as const,
      id: "image-1",
      name: "image.png",
      mimeType: "image/png",
      sizeBytes: 1,
      previewUrl: "blob:local",
      file: new File(["a"], "image.png", { type: "image/png" }),
    };
    const file = {
      type: "file" as const,
      id: "file-1",
      name: "notes.txt",
      mimeType: "text/plain",
      sizeBytes: 1,
      file: new File(["a"], "notes.txt", { type: "text/plain" }),
    };
    sourceActions.addImages(sourceThreadId, [image]);
    sourceActions.addFiles(sourceThreadId, [file]);
    let pathname = "/settings";
    const navigate = vi.fn(() => {
      pathname = `/${targetId}/${nextThreadId}`;
    });
    await expect(
      openTransferredProject({ source, destination, selected, pathname: () => pathname, navigate }),
    ).resolves.toEqual({ keptSourceDraft: false });

    expect(navigate).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: targetId, threadId: nextThreadId },
    });
    expect(useWorkspaceShellStore.getState().session.activeProjectId).toBe(destination.projectId);
    expect(sourceActions.getDraftThreadByProjectId(source.projectId)).toBeNull();
    expect(targetActions.getDraftThreadByProjectId(destination.projectId)).toMatchObject({
      threadId: nextThreadId,
      branch: null,
      worktreePath: null,
    });
    expect(useComposerDraftStore.getState().draftsByThreadId[targetThreadKey]).toMatchObject({
      prompt: "Draft text",
      images: [image],
      files: [file],
    });
  });

  it("still opens the destination when the remembered source draft changes", async () => {
    const selected = selectSourceDraft();
    useWorkspaceShellStore.getState().rememberThread(source.projectId, ThreadId.make("other"));
    let pathname = "/settings";
    const navigate = vi.fn(() => {
      pathname = "/";
    });
    await expect(
      openTransferredProject({ source, destination, selected, pathname: () => pathname, navigate }),
    ).resolves.toEqual({ keptSourceDraft: true });

    expect(navigate).toHaveBeenCalledWith({ to: "/" });
    expect(sourceActions.getDraftThreadByProjectId(source.projectId)?.threadId).toBe(
      sourceThreadId,
    );
    expect(targetActions.getDraftThreadByProjectId(destination.projectId)).toBeNull();
  });

  it("preserves newer source edits made while destination navigation settles", async () => {
    const selected = selectSourceDraft();
    let pathname = "/settings";
    await expect(
      openTransferredProject({
        source,
        destination,
        selected,
        pathname: () => pathname,
        navigate: async () => {
          sourceActions.setPrompt(sourceThreadId, "Updated on source");
          pathname = `/${targetId}/${nextThreadId}`;
        },
      }),
    ).resolves.toEqual({ keptSourceDraft: true });

    const { draftsByThreadId } = useComposerDraftStore.getState();
    expect(
      draftsByThreadId[scopedComposerThreadId(source.environmentId, sourceThreadId)]?.prompt,
    ).toBe("Updated on source");
    expect(draftsByThreadId[targetThreadKey]).toBeUndefined();
  });

  it("keeps the source draft and removes the staged copy if navigation is superseded", async () => {
    const selected = selectSourceDraft();
    await expect(
      openTransferredProject({
        source,
        destination,
        selected,
        pathname: () => "/settings",
        navigate: () => Promise.resolve(),
      }),
    ).rejects.toThrow("The destination project could not be opened.");

    expect(sourceActions.getDraftThreadByProjectId(source.projectId)?.threadId).toBe(
      sourceThreadId,
    );
    expect(targetActions.getDraftThreadByProjectId(destination.projectId)).toBeNull();
  });
});
