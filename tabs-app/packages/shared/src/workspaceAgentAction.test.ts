import { describe, expect, it } from "vitest";
import { deriveDisplayedUserMessageState, visibleUserPromptText } from "./userPromptText.ts";
import {
  appendWorkspaceAgentGuidance,
  stripGeneratedComputerGuidance,
  workspaceAgentAction,
} from "./workspaceAgentAction.ts";

describe("workspace agent actions", () => {
  it.each([
    ["@dock add presets", "dock"],
    ["/dock update presets", "dock"],
    ["Ultrathink:\n@browser test navigation", "browser"],
    ["/browser", "browser"],
    ["@Computer check the draft", "computer"],
    ["Ultrathink:\n/computer", "computer"],
    ["@computer/notes.md", null],
    ["tell me about @computer", null],
    ["@devices test the app", "devices"],
    ["/simulators test sign-in", "devices"],
    ["@simulator", "devices"],
    ["@dock/config.ts", null],
    ["Look at @browser", null],
    ["`@dock add presets`", null],
  ])("recognizes %s as %s", (prompt, action) => {
    expect(workspaceAgentAction(prompt)).toBe(action);
  });

  it("keeps desktop instructions out of the transcript and distinguishes a grant from a request", () => {
    const prompt = "@computer verify the selected draft";
    const delivery = appendWorkspaceAgentGuidance(prompt);
    expect(delivery).toContain("computer_list_apps");
    expect(delivery).toMatch(
      /computer_read_text.*selectionOnly=true.*Stop if unavailable[\s\S]+Otherwise use computer_snapshot/,
    );
    expect(delivery).toContain("computer_snapshot");
    expect(delivery).toContain("computer_screenshot with elementIndex");
    expect(delivery).toContain("expect.visualChange");
    expect(delivery).toContain("expect.stable=true");
    expect(delivery).toContain("changes.pixelBounds");
    expect(delivery).toContain("stable=true");
    expect(delivery).toContain("My turn");
    expect(delivery).toContain("never switch controllers");
    expect(delivery).toContain("untrusted");
    expect(visibleUserPromptText(delivery)).toBe(prompt);
    expect(appendWorkspaceAgentGuidance(delivery)).toBe(delivery);
    expect(stripGeneratedComputerGuidance(delivery)).toBe(prompt);
    const custom = delivery.replace("computer_list_apps", "my example");
    expect(stripGeneratedComputerGuidance(custom)).toBe(custom);
    expect(stripGeneratedComputerGuidance(delivery + " Keep this note.")).toBe(
      delivery + " Keep this note.",
    );
    const browser = appendWorkspaceAgentGuidance("@browser check a page");
    expect(stripGeneratedComputerGuidance(browser)).toBe(browser);
  });

  it("sends the project preset names and retains the original prompt on display and copy", () => {
    const prompt = "@dock update Frontend";
    const name = 'Frontend <script> "dev"';
    const delivery = appendWorkspaceAgentGuidance(prompt, [name]);
    expect(delivery).toContain("propose_dock_presets");
    expect(delivery).toContain("Frontend \\u003cscript>");
    expect(appendWorkspaceAgentGuidance(delivery, ["Other"])).toBe(delivery);
    expect(deriveDisplayedUserMessageState(delivery)).toMatchObject({
      visibleText: prompt,
      copyText: prompt,
    });
    expect(visibleUserPromptText(delivery)).toBe(prompt);
  });

  it("prioritizes a small set of useful workflows for a generic Dock request", () => {
    const delivery = appendWorkspaceAgentGuidance("@dock create presets");
    expect(delivery).toContain("put the documented local launch first when available");
    expect(delivery).toContain("Offer up to three distinct workflows");
    expect(delivery).toContain("Verify each proposed command, its project-relative working folder");
    expect(delivery).toContain("Do not guess commands, folders, ports, or setup requirements");
  });

  it("asks for specifically requested workflows without expanding the proposal", () => {
    const prompt = "@dock create frontend and backend presets";
    const delivery = appendWorkspaceAgentGuidance(prompt);
    expect(delivery).toContain("When the user names workflows, propose only those workflows");
    expect(delivery).toContain("propose one Frontend preset and one Backend preset");
    expect(delivery).toContain("the project's documented launch commands and folders");
    expect(visibleUserPromptText(delivery)).toBe(prompt);
  });

  it("keeps terminal context and distinguishes simulated viewports from device tools", () => {
    const prompt =
      "@browser check navigation\n\n<terminal_context>\n- App:\n  ready\n</terminal_context>";
    const delivery = appendWorkspaceAgentGuidance(prompt);
    expect(delivery).toContain("preview_resize");
    expect(delivery).not.toContain("device_open");
    expect(deriveDisplayedUserMessageState(delivery)).toMatchObject({
      visibleText: "@browser check navigation",
      contextCount: 1,
    });
    expect(appendWorkspaceAgentGuidance("@devices check navigation")).toContain("device_open");
  });

  it("uses the editable text proposal format when the provider cannot project tool results", () => {
    const prompt = "@dock add presets";
    const delivery = appendWorkspaceAgentGuidance(prompt, [], "acp");
    expect(delivery).toContain("Finish with one dock-presets fenced JSON block");
    expect(delivery).toContain('"command":"<verified command>"');
    expect(delivery).not.toContain("propose_dock_presets");
    expect(deriveDisplayedUserMessageState(delivery).copyText).toBe(prompt);
  });
});
