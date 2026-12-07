import { describe, expect, it } from "vitest";
import { DEFAULT_DOCK_VIEW, useDockState } from "./dockState";
import { cleanDockOutput, reduceDockOutput } from "./useDockOutput";
describe("Dock arrangement", () => {
  it("opens presets by default and remembers an explicit collapse per project", () => {
    expect(DEFAULT_DOCK_VIEW.services).toBe(true);
    useDockState.setState({ views: {} });
    useDockState.getState().update("rail", { services: false });
    expect(useDockState.getState().views.rail?.services).toBe(false);
  });
  it("keeps the open sidebar and the selected terminal scoped to their project", () => {
    useDockState.setState({ views: {} });
    useDockState.getState().update("a", { services: false, selected: "fe" });
    useDockState.getState().update("b", { selected: "other" });
    expect(useDockState.getState().views.a?.services).toBe(false);
    expect(useDockState.getState().views.b?.services).toBe(DEFAULT_DOCK_VIEW.services);
  });
});
describe("Dock captured output", () => {
  it("strips terminal controls and bounds retained output", () => {
    expect(cleanDockOutput("\x1b[31mError\x1b[0m\r\n")).toBe("Error\n");
    const output = reduceDockOutput(undefined, {
      type: "output",
      threadId: "dock",
      terminalId: "fe",
      data: "x".repeat(200000),
    });
    expect(output.text).toHaveLength(128000);
    const stopped = reduceDockOutput(output, {
      type: "exited",
      threadId: "dock",
      terminalId: "fe",
      exitCode: 1,
      exitSignal: null,
    });
    expect(stopped.exitCode).toBe(1);
    expect(stopped.text).toBe(output.text);
  });
});
