import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";

import { DockPresetProposal } from "./dockPresetProposal.ts";

const decode = Schema.decodeUnknownSync(DockPresetProposal);
const frontend = { label: "Frontend", command: "bun run dev", cwd: "apps/web" };

describe("Dock preset proposals", () => {
  it("accepts adds and updates with project-relative working directories", () => {
    expect(
      decode({
        presets: [
          frontend,
          { label: " API ", command: " bun run dev ", cwd: "apps\\api", updateLabel: "Backend" },
        ],
      }),
    ).toEqual({
      presets: [
        frontend,
        { label: "API", command: "bun run dev", cwd: "apps\\api", updateLabel: "Backend" },
      ],
    });
  });

  it.each([
    { presets: [] },
    { presets: Array.from({ length: 13 }, () => frontend) },
    { presets: [{ ...frontend, command: "bun run dev\nbun run test" }] },
    { presets: [{ ...frontend, command: "a".repeat(4_001) }] },
    { presets: Array.from({ length: 4 }, () => ({ ...frontend, command: "😀".repeat(950) })) },
    { presets: [{ ...frontend, cwd: "apps/../outside" }] },
    { presets: [{ ...frontend, cwd: "C:\\Users\\me" }] },
    { presets: [{ ...frontend, cwd: "/var" }] },
    { presets: [{ ...frontend, autoStart: true }] },
    { presets: [frontend], projectId: "other-project" },
  ])("rejects unsupported input %#", (input) => {
    expect(() => decode(input)).toThrow();
  });
});
