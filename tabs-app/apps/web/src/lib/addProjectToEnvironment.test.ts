import { EnvironmentId, ProjectId } from "@tabs/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const connection = vi.hoisted(() => ({
  environmentApi: vi.fn(),
  getPrimaryEnvironmentId: vi.fn(),
  listManualConnections: vi.fn(),
}));

vi.mock("../connection/environmentApiRegistry", () => connection);
vi.mock("../connection/manualConnections", () => connection);
vi.mock("./utils", async () => {
  const { ProjectId } = await import("@tabs/contracts");
  return { newProjectId: () => ProjectId.make("new-project") };
});

import { addProjectToEnvironment, verifiedTransferEnvironment } from "./addProjectToEnvironment";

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

  it("reads only selected files and copies into the registered clone after completion", async () => {
    const operations: string[] = [];
    const read = vi.fn(async () => {
      operations.push("read");
      return { base64: "AA==" };
    });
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
              startClone: async () => {
                operations.push("clone");
                return started;
              },
              onClones: (receive: (event: unknown) => void) => {
                operations.push("wait");
                receive([{ ...started, destinationPath: started.cwd, phase: "done" }]);
                return unsubscribe;
              },
              transferWriteFile: write,
            },
    }));
    const failures = await addProjectToEnvironment({
      source,
      repository,
      targetId,
      title: "Project",
      destinationPath: "~/repo",
      selectedPaths: ["secret.local"],
      onStarted: () => {},
      onProgress: () => {},
    });
    expect(operations).toEqual(["read", "clone", "wait", "write"]);
    expect(read.mock.calls).toEqual([[{ ...source, relativePath: "secret.local" }]]);
    expect(write.mock.calls).toEqual([
      [
        {
          environmentId: targetId,
          projectId: started.projectId,
          workspaceRoot: started.cwd,
          relativePath: "app/secret.local",
          base64: "AA==",
        },
      ],
    ]);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(failures).toEqual(["secret.local — Already exists"]);
  });
});
