import { writeFile } from "node:fs/promises";
import type { NativeWindowFrame, ProviderInstanceId, ThreadId } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { PNG } from "pngjs";
import * as ComputerUse from "../computerUse/ComputerUseService.ts";
import type { ComputerRequest } from "../computerUse/commands.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../serverSettings.ts";

export const fixtureWindow = {
  id: "window-2",
  pid: 31,
  title: "Report",
  app: "Reports",
  frame: { x: -250, y: 120, width: 300, height: 160 },
};
export const region = { x: 30, y: 20, width: 180, height: 100 };

// The real window controller, image worker and grant checks run against a private Retina window.
export const makeComputerFixture = Effect.fn("makeComputerFixture")(function* (
  threadId: ThreadId,
  providerInstanceId: ProviderInstanceId,
  options: {
    readonly foreground?: boolean;
    readonly size?: Pick<NativeWindowFrame, "width" | "height">;
  } = {},
) {
  const window = { ...fixtureWindow, frame: { ...fixtureWindow.frame, ...options.size } };
  const inputs: ComputerRequest[] = [];
  const paths: string[] = [];
  const readLimits: number[] = [];
  const png = new PNG({ width: window.frame.width * 2, height: window.frame.height * 2 });
  png.data.fill(255);
  const secondCapture = Promise.withResolvers<void>();
  const afterInputCapture = Promise.withResolvers<void>();
  const scene = {
    blocked: false,
    frontmost: null as boolean | null,
    focusChecks: 0,
    button: "Export",
    changeAfterClick: false,
    controlFrame: {
      x: window.frame.x + region.x,
      y: window.frame.y + region.y,
      width: region.width,
      height: region.height,
    } as NativeWindowFrame | undefined,
    drawAfterClick: false,
    drawOnCapture: 0,
    animation: [] as number[],
    stallCapture: false,
    changeOnRead: 0,
    missingOnRead: 0,
    status: "Label 0",
    fieldValue: "",
    selection: undefined as { start: number; end: number } | undefined,
    fieldReads: 0,
    focusedField: false,
    focusedWindow: false,
    duplicateFocus: false,
    lostFieldFocus: false,
    fieldOffset: 1,
    fieldReference: undefined as string | undefined,
    expandAfterClick: 0,
    reads: 0,
    labelCount: 24,
    truncated: false,
    replaceOther: false,
    noReadback: false,
    moveAfterClick: false,
    resizeAfterClick: undefined as Pick<NativeWindowFrame, "width" | "height"> | undefined,
  };
  const runtime: ComputerUse.RuntimeInvoker = async (request, _platform, signal) => {
    const reply = (result: object) => ({
      stdout: JSON.stringify({ ok: true, ...result }),
      stderr: "",
    });
    if (request.op === "listWindows") {
      return reply({
        windows: [window],
        permissions: { capabilities: { windowSelection: true, foregroundInput: true } },
      });
    }
    if (!("app" in request) || request.app.kind !== "window" || request.app.id !== window.id) {
      throw new Error("Unscoped native operation");
    }
    if (request.op === "windowFrame") {
      scene.focusChecks++;
      return reply({ frame: window.frame, frontmost: scene.frontmost });
    }
    if (request.op === "readText") {
      scene.fieldReads++;
      if (
        request.native?.foreground !== false ||
        request.native.title !== window.title ||
        request.elementIndex === undefined ||
        request.native.elements?.[request.elementIndex] !==
          (scene.fieldReference ?? "Label " + scene.fieldOffset)
      ) {
        throw new Error("Missing field reference");
      }
      if (scene.blocked)
        return reply({ ok: false, code: "sensitive_field", message: "Protected control." });
      if (request.native.focused && scene.lostFieldFocus)
        return reply({
          ok: false,
          code: "focus_changed",
          message: "The selected field lost focus.",
        });
      if (scene.replaceOther)
        return reply({ ok: false, code: "stale_observation", message: "The field changed." });
      const { fieldValue: value, selection } = scene;
      return reply({
        fieldText:
          request.selectionOnly && selection
            ? {
                selectedText: value.slice(selection.start, selection.end),
                selection,
                fieldLength: value.length,
              }
            : { value, selection },
      });
    }
    if (request.op === "screenshot") {
      if (
        request.elementIndex !== undefined &&
        request.native?.elements?.[request.elementIndex] !== "Button"
      )
        throw new Error("Missing the live control reference");
      paths.push(request.path);
      if (paths.length === 2) secondCapture.resolve();
      if (inputs.length) afterInputCapture.resolve();
      if (paths.length === scene.drawOnCapture) png.data[(140 * png.width + 240) * 4] = 0;
      const nextRed = scene.animation.shift();
      if (nextRed !== undefined) png.data[(140 * png.width + 240) * 4] = nextRed;
      await writeFile(request.path, PNG.sync.write(png, { deflateLevel: 1, filterType: 0 }));
      if (scene.stallCapture && signal && !signal.aborted)
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      return scene.blocked
        ? reply({ ok: false, code: "sensitive_field", message: "Protected control." })
        : reply({
            action: {
              path: "synthetic",
              detail: "captured",
              delivery: "background",
              ...(request.elementIndex !== undefined ? { controlFrame: scene.controlFrame } : {}),
            },
          });
    }
    const mutates = request.op !== "snapshot";
    if (mutates) {
      inputs.push(request);
      if (scene.resizeAfterClick) {
        window.frame = { ...window.frame, ...scene.resizeAfterClick };
        png.width = window.frame.width * 2;
        png.height = window.frame.height * 2;
        png.data = Buffer.alloc(png.width * png.height * 4, 255);
        scene.resizeAfterClick = undefined;
      }
      if (scene.changeAfterClick) scene.button = "Exported";
      if (scene.expandAfterClick) scene.labelCount = scene.expandAfterClick;
      if (scene.drawAfterClick) png.data[(140 * png.width + 240) * 4] = 0;
      if (scene.fieldValue) scene.fieldValue = "Ready";
      if (scene.noReadback)
        return reply({
          action: { path: "accessibility", delivery: "background", detail: "pressed" },
        });
    } else {
      readLimits.push(request.maxNodes);
      scene.reads++;
      if (scene.reads === scene.missingOnRead)
        return reply({ ok: false, code: "window_not_found", message: "Window is unavailable." });
      if (scene.reads === scene.changeOnRead) scene.button = "Exported";
    }
    const limit = "maxNodes" in request ? (request.maxNodes ?? 400) : 400;
    const labels = [
      "Window",
      "Button",
      ...Array.from({ length: scene.labelCount }, (_, i) => `Label ${i}`),
    ].slice(0, limit);
    const subtree = request.op === "snapshot" ? request.rootElementIndex : undefined;
    const focusedProbe = request.native?.selectionScope === "focused";
    const fieldIndex = scene.fieldOffset + 3;
    const codePoints = Array.from(scene.fieldValue.replace(/[\r\n\t]+/gu, " "));
    const preview = codePoints.slice(0, 100).join("") + (codePoints.length > 100 ? "..." : "");
    const body = [
      scene.focusedWindow ? "1 Window/StandardWindow (focused)" : "1 Window",
      `\t2 Button${focusedProbe ? "" : ` "${scene.button}"`}${scene.duplicateFocus ? " (focused)" : ""}`,
      ...labels
        .slice(2)
        .map((label, i) =>
          i === scene.fieldOffset && scene.fieldValue
            ? `\t${i + 3} TextField${focusedProbe ? "" : ` "Report status" value=${JSON.stringify(preview)}`}${scene.focusedField ? " (focused)" : ""}`
            : `\t${i + 3} StaticText${focusedProbe ? "" : ` "${i === 0 ? scene.status : label}"`}`,
        ),
    ];
    const lines = subtree === undefined || subtree === 1 ? body : body.slice(subtree - 1, subtree);
    return reply({
      ...(mutates
        ? {
            action: {
              path: request.native?.foreground ? "synthetic" : "accessibility",
              delivery: request.native?.foreground ? "foreground" : "background",
              detail: "pressed",
            },
          }
        : {}),
      snapshot: {
        id: "not-a-grant",
        window: {
          key: window.id,
          title: window.title,
          frame: scene.moveAfterClick && inputs.length ? { ...window.frame, x: 50 } : window.frame,
        },
        app: { name: window.app, bundleId: null, pid: window.pid },
        treeText: [
          "App: Reports",
          'Window: "Report"',
          "",
          ...lines,
          "",
          `${lines.length} elements.`,
        ].join("\n"),
        elements: labels.map((label, index) => {
          if (focusedProbe && (index + 1 !== fieldIndex || !scene.focusedField)) return null;
          if (scene.replaceOther && index === 3) return "replacement-control";
          return index + 1 === fieldIndex ? (scene.fieldReference ?? label) : label;
        }),
        elementCount: lines.length,
        selectionElementIndex: focusedProbe && scene.focusedField ? fieldIndex : null,
        focusedElementIndex: scene.focusedField ? fieldIndex : 2,
        truncated: scene.truncated || scene.labelCount + 2 > limit,
        scale: 2,
      },
    });
  };
  const computer = yield* ComputerUse.make(runtime, "darwin");
  const layer = Layer.mergeAll(
    Layer.succeed(ComputerUse.ComputerUse, computer),
    Settings.layerTest({ computerUseEnabled: true }),
    Layer.mock(ThreadManagementService)({
      getThreadShell: () =>
        Effect.succeed({
          id: threadId,
          archivedAt: null,
          deletedAt: null,
          activeRunId: "run-1",
          runtimeMode: "approval-required",
          interactionMode: "default",
          providerInstanceId,
        } as never),
    }),
  );
  const { foregroundReviewId } = yield* computer.control({ op: "list", threadId });
  const { grant } = yield* computer.control({
    op: "attach",
    threadId,
    windowId: window.id,
    reviewedWindow: window,
    replaces: null,
    ...(options.foreground && foregroundReviewId ? { foregroundReviewId } : {}),
    foreground: options.foreground === true,
  });
  if (!grant) throw new Error("No fixture window grant");
  return {
    computer,
    layer,
    app: grant.selector,
    scene,
    inputs,
    paths,
    png,
    readLimits,
    secondCapture: secondCapture.promise,
    afterInputCapture: afterInputCapture.promise,
  };
});
