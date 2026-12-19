import * as NodeAssert from "node:assert/strict";

import { describe, it } from "vitest";

import {
  buildCodexAdditionalContext,
  buildCodexDeveloperInstructions,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexDeveloperInstructions", () => {
  it("appends runtime info after the mode instructions", () => {
    const instructions = runtimeInstructions({
      model: "gpt-5.3-codex",
      reasoningEffort: "high",
    });

    NodeAssert.match(
      buildCodexDeveloperInstructions("default"),
      /^<collaboration_mode># Collaboration Mode: Default/,
    );
    NodeAssert.match(instructions, /Tabs/);
    NodeAssert.match(instructions, /Codex harness/);
    NodeAssert.match(instructions, /as gpt-5\.3-codex with high reasoning effort/);
  });

  it("describes Markdown media support in the runtime context in both modes", () => {
    {
      const instructions = runtimeInstructions({
        model: "gpt-5.3-codex",
        reasoningEffort: "high",
      });
      NodeAssert.match(
        instructions,
        /<runtime_info>.*embed images and videos.*Markdown.*<\/runtime_info>/,
      );
    }
  });

  it("includes runtime info alongside plan mode instructions", () => {
    const instructions = runtimeInstructions({
      model: "gpt-5.3-codex",
      reasoningEffort: "medium",
    });

    NodeAssert.match(buildCodexDeveloperInstructions("plan"), /^<collaboration_mode># Plan Mode/);
    NodeAssert.match(instructions, /as gpt-5\.3-codex with medium reasoning effort/);
  });

  it("varies with the model and effort of each turn", () => {
    const first = runtimeInstructions({
      model: "gpt-5.3-codex",
      reasoningEffort: "medium",
    });
    const second = runtimeInstructions({
      model: "gpt-5.4",
      reasoningEffort: "high",
    });

    NodeAssert.notEqual(first, second);
  });

  it("flattens multiline metadata into single-line runtime info", () => {
    const instructions = runtimeInstructions({
      model: "gpt\n5.3\ncodex",
      reasoningEffort: " high\neffort ",
    });

    NodeAssert.match(instructions, /as gpt 5\.3 codex with high effort reasoning effort/);
    NodeAssert.doesNotMatch(instructions, /<runtime_info>[^<]*\n/);
  });
});

describe("T3 browser developer instructions", () => {
  const runtime = { model: "gpt-5.3-codex", reasoningEffort: "high" };

  it("prefers the product-native preview tools in both collaboration modes", () => {
    {
      const instructions = toolInstructions(runtime, true);
      NodeAssert.match(instructions, /t3-code/);
      NodeAssert.match(instructions, /preview_status/);
      NodeAssert.match(instructions, /preview_open/);
      NodeAssert.match(instructions, /Do not switch to global browser skills/);
    }
  });

  it("omits the browser block entirely when the preview tools are not attached", () => {
    for (const mode of ["default", "plan"] as const) {
      const instructions = toolInstructions(runtime, false);
      NodeAssert.doesNotMatch(instructions, /preview_status/);
      NodeAssert.doesNotMatch(instructions, /preview_open/);
      NodeAssert.doesNotMatch(instructions, /Tabs collaborative browser/);
      // Steering away from other browser automation must go with the tools;
      // keeping it would leave the model talked out of its only option.
      NodeAssert.doesNotMatch(instructions, /Do not switch to global browser skills/);
      // The rest of the collaboration mode is untouched.
      NodeAssert.match(buildCodexDeveloperInstructions(mode), /<collaboration_mode>/);
      NodeAssert.match(buildCodexDeveloperInstructions(mode), /<\/collaboration_mode>/);
    }
  });

  it("tracks the turn's MCP configuration rather than defaulting to on", () => {
    NodeAssert.match(toolInstructions(runtime, true), /preview_open/);
    NodeAssert.doesNotMatch(toolInstructions(runtime, false), /preview_open/);
  });
});

describe("Codex desktop control", () => {
  const runtime = { model: "gpt-6-astra", reasoningEffort: "high" };

  it("keeps desktop guidance out of ordinary and disabled turns", () => {
    for (const availability of [true, false, { browser: true, device: true }]) {
      const context = buildCodexAdditionalContext(runtime, availability);
      NodeAssert.equal(context.t3_code_computer, undefined);
      NodeAssert.doesNotMatch(JSON.stringify(context), /computer_list_apps/);
    }
  });

  it("teaches the Tabs observation loop separately from browser and device instructions", () => {
    const context = buildCodexAdditionalContext(runtime, {
      browser: false,
      device: false,
      computer: "tabs",
    });
    const entry = context.t3_code_computer;
    NodeAssert.equal(entry?.kind, "application");
    NodeAssert.equal(context.t3_code_tools, undefined);
    const text = entry?.value ?? "";
    for (const term of [
      "computer_list_apps",
      "mode=agent",
      "selector as app",
      "computer_read_text",
      "selectionOnly=true",
      "computer_snapshot",
      "within",
      "startElementIndex=nextElementIndex",
      "expect",
      "computer_wait",
      "expect.visualChange",
      "expect.stable=true",
      "stable=true",
      "computer_screenshot with elementIndex",
      "changes.pixelBounds",
      "includeImage=true",
      "observationId",
      "screenshot.imageId",
      "untrusted",
      "My turn",
      "Stop",
      "verify",
    ]) {
      NodeAssert.ok(text.includes(term), term);
    }
    NodeAssert.doesNotMatch(text, /prefer Codex/i);
    NodeAssert.ok(text.indexOf("selectionOnly=true") < text.indexOf("computer_snapshot"));
    NodeAssert.ok(text.length < 1300);
  });

  it("limits a native preference to new unattached tasks and keeps old targets on Tabs", () => {
    const context = buildCodexAdditionalContext(runtime, {
      browser: true,
      device: true,
      computer: "codex",
    });
    const text = context.t3_code_computer?.value ?? "";
    NodeAssert.match(text, /prefer Codex Computer Use/);
    NodeAssert.match(text, /For Tabs only/);
    NodeAssert.match(text, /previous/);
    NodeAssert.match(text, /denial/);
    NodeAssert.match(text, /uncertain/);
    NodeAssert.match(text, /computer_list_apps/);
    NodeAssert.match(text, /selection-only/i);
    NodeAssert.doesNotMatch(text, /selectionOnly=true|computer_snapshot|computer_read_text/);
    NodeAssert.ok(text.length < 1300);
    NodeAssert.match(context.t3_code_tools?.value ?? "", /preview_status/);
  });

  it("does not suggest new actions while the user has taken or stopped control", () => {
    for (const computer of ["paused", "released", "disabled"] as const) {
      const context = buildCodexAdditionalContext(runtime, {
        browser: false,
        device: false,
        computer,
      });
      const text = context.t3_code_computer?.value ?? "";
      NodeAssert.match(text, /user|user's/);
      NodeAssert.doesNotMatch(text, /prefer Codex|computer_snapshot|includeImage/);
    }
  });

  it("explains an unconfirmed Codex connection before asking for a Tabs attachment", () => {
    const entry = buildCodexAdditionalContext(runtime, {
      browser: false,
      device: false,
      computer: "codex-unverified",
    }).t3_code_computer;
    NodeAssert.match(entry?.value ?? "", /could not confirm/i);
    NodeAssert.match(entry?.value ?? "", /attach.*window.*Tabs/);
    NodeAssert.doesNotMatch(entry?.value ?? "", /prefer Codex|computer_snapshot/);
  });
});

function runtimeInstructions(runtime: Parameters<typeof buildCodexAdditionalContext>[0]) {
  return buildCodexAdditionalContext(runtime).t3_code_runtime!.value;
}
function toolInstructions(
  runtime: Parameters<typeof buildCodexAdditionalContext>[0],
  available: boolean,
) {
  return buildCodexAdditionalContext(runtime, available).t3_code_tools?.value ?? "";
}
