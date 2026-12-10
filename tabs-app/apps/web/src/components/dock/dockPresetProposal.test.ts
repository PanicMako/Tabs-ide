import type { ProjectServerPresetDefinition } from "@tabs/contracts/settings";
import { describe, expect, it } from "vitest";
import {
  applyDockPresetReview,
  createDockPresetReview,
  parseDockPresetProposal,
} from "./dockPresetProposal";

const api = {
  id: "api",
  label: "API",
  commands: ["npm run api"],
  cwd: "/project/api",
  env: { PORT: "8000" },
  autoStart: true,
  previewUrl: "http://localhost:8000",
} satisfies ProjectServerPresetDefinition;

describe("Dock preset proposals", () => {
  it("parses the bounded assistant response format", () => {
    expect(
      parseDockPresetProposal(
        JSON.stringify({
          presets: [
            { label: " API ", command: " bun run dev ", cwd: "apps/api", updateLabel: "API" },
            { label: "Web", command: "bun run web" },
          ],
        }),
      ),
    ).toEqual([
      { label: "API", command: "bun run dev", cwd: "apps/api", updateLabel: "API" },
      { label: "Web", command: "bun run web" },
    ]);
  });

  it("rejects fields the review cannot show and folders outside the project", () => {
    for (const draft of [
      { autoStart: true },
      { env: { X: "one" } },
      { cwd: "../api" },
      { cwd: "apps\\..\\api" },
      { cwd: "/tmp" },
      { cwd: "C:\\api" },
      { command: "echo hi\necho bye" },
      { command: "echo \u202E rm -rf *" },
    ]) {
      expect(
        parseDockPresetProposal(
          JSON.stringify({ presets: [{ label: "API", command: "dev", ...draft }] }),
        ),
      ).toBeNull();
    }
    expect(parseDockPresetProposal("{")).toBeNull();
    expect(parseDockPresetProposal('{"presets":[]}')).toBeNull();
  });

  it("applies edited additions and updates together without auto-starting or losing metadata", () => {
    const worker = { ...api, id: "worker", label: "Worker" };
    const current = [api, worker];
    const rows = createDockPresetReview(
      [
        { label: "Backend", command: "bun run api", updateLabel: "API" },
        { label: "Frontend", command: "bun run dev", cwd: "apps/web" },
        { label: "Tests", command: "bun test" },
      ],
      current,
    );
    const result = applyDockPresetReview({
      current,
      rows: [rows[0]!, { ...rows[1]!, label: "Web" }, { ...rows[2]!, selected: false }],
      projectCwd: "C:\\project",
      runningIds: [],
      createId: () => "new",
    });
    expect(result).toEqual({
      ok: true,
      count: 2,
      presets: [
        { ...api, label: "Backend", commands: ["bun run api"], autoStart: false },
        worker,
        {
          id: "new",
          label: "Web",
          commands: ["bun run dev"],
          cwd: "C:\\project\\apps\\web",
          env: {},
          autoStart: false,
        },
      ],
    });
  });

  it("requires an exact and unique target for updates", () => {
    const proposal = { label: "Backend", command: "bun run api", updateLabel: "API" };
    expect(createDockPresetReview([proposal], [])[0]?.selected).toBe(false);
    expect(createDockPresetReview([proposal], [{ ...api, label: "api" }])[0]?.selected).toBe(false);
    expect(createDockPresetReview([proposal], [api, { ...api, id: "other" }])[0]?.selected).toBe(
      false,
    );
  });

  it("checks for duplicate names after applying all selected renames", () => {
    const web = { ...api, id: "web", label: "Web" };
    const current = [api, web];
    const rows = createDockPresetReview(
      [
        { label: "Web", command: "bun run web", updateLabel: "API" },
        { label: "API", command: "bun run api", updateLabel: "Web" },
      ],
      current,
    );
    expect(
      applyDockPresetReview({
        current,
        rows,
        projectCwd: "/project",
        runningIds: [],
        createId: () => "new",
      }),
    ).toMatchObject({
      ok: true,
      presets: [
        { id: "api", label: "Web" },
        { id: "web", label: "API" },
      ],
    });
  });

  it("refuses collisions, running presets, and updates changed while under review", () => {
    const rows = createDockPresetReview(
      [
        { label: "API", command: "bun run api", updateLabel: "API" },
        { label: "api", command: "bun test" },
      ],
      [api],
    );
    const apply = (
      current: readonly ProjectServerPresetDefinition[],
      runningIds: readonly string[] = [],
    ) =>
      applyDockPresetReview({
        current,
        rows,
        projectCwd: "/project",
        runningIds,
        createId: () => "new",
      });
    expect(apply([{ ...api, commands: ["edited meanwhile"] }])).toEqual({
      ok: false,
      reason: "changed-preset",
      label: "API",
    });
    expect(apply([api], [api.id])).toEqual({ ok: false, reason: "running-preset", label: "API" });
    expect(apply([api])).toEqual({ ok: false, reason: "duplicate-label", label: "api" });
    expect(api.commands).toEqual(["npm run api"]);
  });
});
