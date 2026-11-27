import { EnvironmentId, ProjectId } from "@tabs/contracts";
import { expect, it, vi } from "vitest";

import { pickTriageEnvironment, startEnvironmentTriage } from "./environmentTriage";

const environmentId = EnvironmentId.makeUnsafe("remote");
const projectId = ProjectId.makeUnsafe("scratch");

function fixture() {
  const prepareTriage = vi.fn(async () => ({ prompt: "remote playbook" }));
  const ensureScratch = vi.fn(async () => ({ projectId }));
  const connected = vi.fn(() => true);
  const stillViewing = vi.fn(() => true);
  const openDraft = vi.fn(async () => {});
  return {
    prepareTriage,
    ensureScratch,
    connected,
    stillViewing,
    openDraft,
    start: () =>
      startEnvironmentTriage({
        environmentId,
        api: { server: { prepareTriage }, projects: { ensureScratch } },
        connected,
        stillViewing,
        openDraft,
      }),
  };
}

it("prepares and opens the scratch draft on the same environment", async () => {
  const f = fixture();
  await f.start();
  expect(f.prepareTriage).toHaveBeenCalledOnce();
  expect(f.ensureScratch).toHaveBeenCalledOnce();
  expect(f.openDraft).toHaveBeenCalledWith(environmentId, projectId, "remote playbook");
});

it("reports a preparation failure without opening a scratch project", async () => {
  const f = fixture();
  f.prepareTriage.mockRejectedValue(new Error("preparation failed"));
  await expect(f.start()).rejects.toThrow("preparation failed");
  expect(f.ensureScratch).not.toHaveBeenCalled();
  expect(f.openDraft).not.toHaveBeenCalled();
});

it("reports a scratch failure without opening a draft", async () => {
  const f = fixture();
  f.ensureScratch.mockRejectedValue(new Error("scratch failed"));
  await expect(f.start()).rejects.toThrow("scratch failed");
  expect(f.openDraft).not.toHaveBeenCalled();
});

it("propagates a failure opening the draft", async () => {
  const f = fixture();
  f.openDraft.mockRejectedValue(new Error("draft failed"));
  await expect(f.start()).rejects.toThrow("draft failed");
});

it("does not use the scratch result after a disconnect", async () => {
  const f = fixture();
  f.connected.mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false);
  await expect(f.start()).rejects.toThrow("connection is unavailable");
  expect(f.openDraft).not.toHaveBeenCalled();
});

it("does not navigate if the user leaves while scratch is preparing", async () => {
  const f = fixture();
  f.stillViewing.mockReturnValueOnce(true).mockReturnValue(false);
  await f.start();
  expect(f.openDraft).not.toHaveBeenCalled();
});

it("selects only the owning environment when a conversation is open", () => {
  const input = {
    primary: "local",
    connected: ["local", "remote"],
    supportsTriage: (id: string) => id !== "unsupported",
  };
  expect(pickTriageEnvironment({ ...input, onScreen: "remote" })).toBe("remote");
  expect(pickTriageEnvironment({ ...input, onScreen: "unsupported" })).toBeNull();
});

it("prefers the primary environment on the home screen and falls back to a supported connection", () => {
  const input = {
    onScreen: null,
    connected: ["unsupported", "remote"],
    supportsTriage: (id: string) => id !== "unsupported",
  };
  expect(pickTriageEnvironment({ ...input, primary: "local" })).toBe("local");
  expect(pickTriageEnvironment({ ...input, primary: "unsupported" })).toBe("remote");
  expect(pickTriageEnvironment({ ...input, primary: null, connected: [] })).toBeNull();
});
