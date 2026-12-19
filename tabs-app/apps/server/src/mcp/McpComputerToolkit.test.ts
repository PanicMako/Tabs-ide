import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { NodeHttpServer } from "@effect/platform-node";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@tabs/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema, McpServer } from "effect/unstable/ai";
import * as McpProtocol from "effect/unstable/ai/McpProtocol";
import { HttpRouter, HttpServer } from "effect/unstable/http";
import { PNG } from "pngjs";

import {
  makeComputerFixture,
  region,
  fixtureWindow as window,
} from "./McpComputerToolkit.testkit.ts";
import * as Settings from "../serverSettings.ts";
import { MAX_MAX_NODES, MAX_SELECTION_FIELD_LENGTH } from "../computerUse/commands.ts";
import { layerComputerToolkit, makeMcpAuthMiddleware } from "./McpHttpServer.ts";
import { McpInvocationContext, type McpThreadInvocationScope } from "./McpInvocationContext.ts";
import { McpSessionRegistry } from "./McpSessionRegistry.ts";

const threadId = ThreadId.make("desktop-thread");
const providerInstanceId = ProviderInstanceId.make("codex");
const invocation: McpThreadInvocationScope = {
  environmentId: EnvironmentId.make("desktop-environment"),
  requestNamespace: "provider-session",
  capabilities: new Set(["orchestration"] as const),
  client: undefined,
  issuedAt: 1,
  thread: { threadId, providerInstanceId, providerSessionId: "ps-1" },
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-test", version: "1.0.0" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

function fixture(size?: Pick<typeof window.frame, "width" | "height">) {
  return Effect.gen(function* () {
    const desktop = yield* makeComputerFixture(threadId, providerInstanceId, {
      foreground: true,
      ...(size ? { size } : {}),
    });
    const layer = layerComputerToolkit.pipe(
      Layer.provideMerge(McpServer.McpServer.layer),
      Layer.provideMerge(desktop.layer),
    );
    // The untyped registry erases the provided toolkit dependencies.
    const services = yield* Layer.build(layer as Layer.Layer<Layer.Success<typeof layer>, unknown>);
    const server = Context.get(services, McpServer.McpServer);
    const call = (name: string, args: Record<string, unknown> = {}) =>
      server
        .callTool({
          name,
          arguments:
            name === "computer_list_apps" || name === "computer_permissions"
              ? args
              : { app: desktop.app, ...args },
        })
        .pipe(
          Effect.provideService(McpSchema.McpServerClient, client),
          Effect.provideService(McpInvocationContext, invocation),
        );
    return { ...desktop, call, services };
  });
}

function resultFields(result: McpSchema.CallToolResult) {
  const first = result.content[0];
  const value =
    result.structuredContent ?? (first?.type === "text" ? JSON.parse(first.text) : undefined);
  if (value == null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected the registered tool to return a structured result.");
  }
  return value as Readonly<Record<string, unknown>>;
}

function visualInput(result: McpSchema.CallToolResult) {
  expect(result.isError).toBe(false);
  expect(result.content.map(({ type }) => type)).toEqual(["text", "image"]);
  expect(result.structuredContent).toBeUndefined();
  const { observationId, screenshot } = resultFields(result) as {
    observationId: string;
    screenshot: { imageId: string };
  };
  expect(screenshot.imageId).toBeTruthy();
  expect(screenshot).not.toHaveProperty("data");
  expect(JSON.stringify(result.content[0])).not.toContain("iVBOR");
  return { observationId, imageId: screenshot.imageId, foreground: true, x: 180, y: 100 };
}

it.effect("exposes an actionable selector only while the agent has window access", () =>
  Effect.gen(function* () {
    const { app, call, computer, inputs, paths, scene } = yield* fixture();
    const list = () => call("computer_list_apps").pipe(Effect.map(resultFields));
    expect(yield* list()).toEqual({
      mode: "agent",
      selector: app,
      foreground: true,
      treeIsDiff: false,
      tree: `${app} | Reports | Report | accessibility and physical input allowed`,
    });
    expect(scene.reads).toBe(0);
    yield* computer.control({ op: "take", threadId, selector: app });
    const reads = scene.reads;
    const paused = yield* list();
    expect(paused).toMatchObject({
      mode: "user",
      tree: expect.stringContaining("user has control"),
    });
    expect(JSON.stringify(paused)).not.toContain("Report");
    expect(paused).not.toHaveProperty("selector");
    expect(paused).not.toHaveProperty("foreground");
    yield* computer.control({ op: "revoke", threadId, selector: app });
    const stopped = yield* list();
    expect(stopped).toMatchObject({
      mode: "unattached",
      tree: expect.stringContaining("Ask the user"),
    });
    expect(JSON.stringify(stopped)).not.toContain(app);
    expect(stopped).not.toHaveProperty("selector");
    expect(stopped).not.toHaveProperty("foreground");
    expect(scene.reads).toBe(reads);
    expect(inputs).toHaveLength(0);
    expect(paths).toHaveLength(0);
  }),
);

it.effect("reveals a pending user note before a selection read without exposing the window", () =>
  Effect.gen(function* () {
    const { app, call, computer, scene } = yield* fixture();
    const meaning = "Read only the highlighted sentence.";
    const list = () => call("computer_list_apps").pipe(Effect.map(resultFields));
    const { grant } = yield* computer.control({ op: "take", threadId, selector: app });
    scene.focusedField = true;
    scene.fieldValue = "private opening before reviewed text";
    scene.selection = { start: 23, end: 31 };
    const returned = yield* computer.control({
      op: "resume",
      threadId,
      selector: app,
      takeoverId: grant!.takeoverId!,
      meaning,
    });
    const reads = scene.reads;
    const status = yield* computer.control({ op: "status", threadId });
    expect(JSON.stringify([returned, status])).not.toContain(meaning);
    const discovery = yield* list();
    expect(discovery.userDemonstration).toBe(meaning);
    expect(JSON.stringify(discovery)).not.toMatch(/private opening|reviewed text/);
    expect(scene.reads).toBe(reads);
    const result = yield* call("computer_read_text", { selectionOnly: true });
    expect(resultFields(result).textPage).toMatchObject({ text: "reviewed", scope: "selection" });
    expect(JSON.stringify(result)).not.toContain("private opening");
    expect(yield* list()).not.toHaveProperty("userDemonstration");
    yield* computer.control({ op: "take", threadId, selector: app });
    expect(yield* list()).not.toHaveProperty("userDemonstration");
  }),
);

it.effect("keeps a read-only window inspectable across denied input, file saves and takeover", () =>
  Effect.gen(function* () {
    const { app: previous, call, computer, inputs, paths, scene } = yield* fixture();
    const { grant } = yield* computer.control({
      op: "attachReadOnly",
      threadId,
      reviewedWindow: window,
    });
    if (!grant) throw new Error("Expected a read-only grant");
    const app = grant.selector;
    expect(app).not.toBe(previous);
    const list = () => call("computer_list_apps").pipe(Effect.map(resultFields));
    const access = { mode: "agent", selector: app, foreground: false, readOnly: true };
    expect(yield* list()).toMatchObject({ ...access, tree: expect.stringContaining("read-only") });
    expect((yield* call("computer_snapshot", { app: previous })).isError).toBe(true);

    scene.focusedField = true;
    scene.frontmost = true;
    scene.fieldValue = "Draft ready";
    scene.selection = { start: 6, end: 11 };
    const selection = yield* call("computer_read_text", { app, selectionOnly: true });
    expect(resultFields(selection).textPage).toMatchObject({ scope: "selection", text: "ready" });
    expect(JSON.stringify(selection)).not.toContain("Draft");
    const focus = resultFields(yield* call("computer_focus_app", { app }));
    expect(focus).toMatchObject({ frontmost: true, note: expect.stringContaining("read-only") });
    const query = resultFields(yield* call("computer_snapshot", { app, query: "Export" }));
    expect(query.matchingIndexes).toEqual([2]);
    const wait = resultFields(
      yield* call("computer_wait", {
        app,
        control: { label: "Report status", value: "Draft ready" },
      }),
    );
    expect(wait.matchingIndexes).toEqual([4]);
    const { observationId } = resultFields(yield* call("computer_snapshot", { app }));
    const target = { app, observationId };
    const image = yield* call("computer_screenshot", { ...target, region });
    const { imageId } = visualInput(image);
    expect(resultFields(image)).not.toHaveProperty("path");
    expect(resultFields(image).note).toMatch(/read-only/i);
    expect(resultFields(image).note).not.toMatch(/for pixel input/i);
    expect(paths).toHaveLength(1);
    expect(paths.some(existsSync)).toBe(false);

    const counts = () => ({
      reads: scene.reads,
      focus: scene.focusChecks,
      fields: scene.fieldReads,
      captures: paths.length,
    });
    const before = counts();
    for (const [name, args] of [
      ["computer_click", { elementIndex: 2 }],
      [
        "computer_click",
        { imageId, x: 180, y: 100, foreground: true, expect: { visualChange: {} } },
      ],
      ["computer_right_click", { elementIndex: 2, foreground: true }],
      ["computer_drag", { fromElementIndex: 2, toElementIndex: 4, foreground: true }],
      ["computer_scroll", { elementIndex: 4, direction: "down" }],
      ["computer_secondary_action", { elementIndex: 2, action: "AXPress" }],
      ["computer_type", { text: "edit" }],
      ["computer_set_value", { elementIndex: 4, value: "replacement" }],
      ["computer_key", { key: "Return", foreground: true }],
      ["computer_screenshot", { save: true }],
    ] as const) {
      const denied = yield* call(name, { ...target, ...args });
      expect(denied.isError, name).toBe(true);
      expect(resultFields(denied), name).toMatchObject({
        code: "capability_denied",
        message: expect.stringMatching(/read-only.*another controller/i),
      });
    }
    expect(counts()).toEqual(before);
    expect(inputs).toEqual([]);
    const field = yield* call("computer_read_text", { ...target, elementIndex: 4 });
    expect(resultFields(field)).toMatchObject({
      observationId,
      textPage: { scope: "field", text: "Draft ready" },
    });
    const zoom = yield* call("computer_screenshot", {
      ...target,
      imageId,
      region: { x: 160, y: 96, width: 32, height: 32 },
    });
    const zoomed = visualInput(zoom);
    expect(zoomed.observationId).toBe(observationId);
    scene.drawOnCapture = paths.length + 1;
    const changed = yield* call("computer_wait", {
      app,
      visualChange: { observationId, imageId: zoomed.imageId },
    });
    expect(resultFields(changed).note).toMatch(/inspect/i);
    expect(resultFields(changed).note).not.toMatch(/for pixel input/i);

    const paused = yield* computer.control({ op: "take", threadId, selector: app });
    expect(yield* list()).toMatchObject({ mode: "user" });
    expect((yield* call("computer_snapshot", { app })).isError).toBe(true);
    const resumed = yield* computer.control({
      op: "resume",
      threadId,
      selector: app,
      takeoverId: paused.grant!.takeoverId!,
    });
    expect(resumed.grant).toMatchObject(access);
    expect(yield* list()).toMatchObject(access);
    const fresh = resultFields(yield* call("computer_snapshot", { app }));
    expect(fresh.observationId).toEqual(expect.any(String));
    const denied = yield* call("computer_click", {
      app,
      observationId: fresh.observationId,
      elementIndex: 2,
    });
    expect(resultFields(denied)).toMatchObject({
      code: "capability_denied",
      message: expect.stringContaining("read-only"),
    });
    expect(inputs).toEqual([]);
    expect(paths.some(existsSync)).toBe(false);
  }),
);

it.effect(
  "checks the exact window's focus without raising it or replacing the current observation",
  () =>
    Effect.gen(function* () {
      const { app, call, computer, inputs, scene } = yield* fixture();
      const { observationId } = resultFields(yield* call("computer_snapshot"));
      const status = yield* computer.control({ op: "status", threadId });
      for (const frontmost of [null, false, true]) {
        scene.frontmost = frontmost;
        const checked = yield* call("computer_focus_app");
        expect(checked.isError).toBe(false);
        expect(resultFields(checked)).toMatchObject({
          frontmost,
          treeIsDiff: false,
          note: expect.any(String),
        });
        expect(resultFields(checked)).not.toHaveProperty("observationId");
        expect(yield* computer.control({ op: "status", threadId })).toEqual(status);
      }
      expect(inputs).toHaveLength(0);
      expect(scene.reads).toBe(1);
      expect((yield* call("computer_click", { observationId, elementIndex: 2 })).isError).toBe(
        false,
      );
      expect(inputs.map(({ op }) => op)).toEqual(["click"]);
      yield* computer.control({ op: "take", threadId, selector: app });
      expect((yield* call("computer_focus_app")).isError).toBe(true);
      yield* computer.control({ op: "revoke", threadId, selector: app });
      expect((yield* call("computer_focus_app")).isError).toBe(true);
      expect(scene.focusChecks).toBe(3);
    }),
);

it.effect("refuses unknown desktop parameters before a read, capture or input can widen", () =>
  Effect.gen(function* () {
    const { call, scene, paths, inputs } = yield* fixture();
    scene.focusedField = true;
    scene.fieldValue = "private opening selected private tail";
    scene.selection = { start: 16, end: 24 };
    const { observationId } = resultFields(yield* call("computer_snapshot"));
    const target = { observationId, elementIndex: 4 };
    for (const [tool, args, key] of [
      ["computer_read_text", { ...target, selection_only: true }, "selection_only"],
      ["computer_read_text", { ...target, selectedOnly: true }, "selectedOnly"],
      ["computer_snapshot", { selectionOnly: true }, "selectionOnly"],
      ["computer_snapshot", { control: { role: "button", withinGroup: "Report" } }, "withinGroup"],
      ["computer_screenshot", { observationId, element_index: 2 }, "element_index"],
      ["computer_wait", { text: "Export", observationId }, "observationId"],
      ["computer_type", { observationId, element_index: 2, text: "private edit" }, "element_index"],
      [
        "computer_click",
        { observationId, elementIndex: 2, expected: { text: "Export" } },
        "expected",
      ],
      [
        "computer_click",
        { observationId, elementIndex: 2, expect: { text: "Export", stableFor: 2 } },
        "stableFor",
      ],
    ] as const) {
      const error = yield* call(tool, args).pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "InvalidParams", message: expect.stringContaining(key) });
      expect(error.message).not.toMatch(/private edit|private opening|private tail/);
    }
    expect(scene.reads).toBe(1);
    expect(scene.fieldReads).toBe(0);
    expect(paths).toHaveLength(0);
    expect(inputs).toHaveLength(0);
    const result = yield* call("computer_read_text", { ...target, selectionOnly: true });
    expect(resultFields(result).textPage).toMatchObject({ scope: "selection", text: "selected" });
  }),
);

it.effect("accepts only a current window ID on an explicitly scoped snapshot", () =>
  Effect.gen(function* () {
    const { call, scene, paths } = yield* fixture();
    const first = resultFields(yield* call("computer_snapshot"));
    const second = resultFields(
      yield* call("computer_snapshot", { observationId: first.observationId }),
    );
    expect(second.observationId).toEqual(expect.any(String));
    expect(second.observationId).not.toBe(first.observationId);
    for (const observationId of [first.observationId, "", "unknown"]) {
      const refused = yield* call("computer_snapshot", { observationId, includeImage: true });
      expect(refused.isError).toBe(true);
    }
    expect(scene.reads).toBe(2);
    expect(paths).toHaveLength(0);
    expect((yield* call("computer_snapshot")).isError).toBe(false);
  }),
);

it.effect(
  "reads just the focused selection before a snapshot and gives it no input privileges",
  () =>
    Effect.gen(function* () {
      const { app, call, scene, computer, inputs, paths, readLimits } = yield* fixture();
      const prefix = "Private opening 💡";
      const selection = "東京📊\n2";
      scene.fieldValue = prefix + selection + "private tail";
      scene.selection = { start: prefix.length, end: prefix.length + selection.length };
      scene.focusedField = true;
      scene.focusedWindow = true;
      const read = { selectionOnly: true, maxCharacters: 3 };
      const first = yield* call("computer_read_text", read);
      const { observationId, textPage } = resultFields(first);
      expect(first.isError).toBe(false);
      expect(readLimits).toEqual([MAX_MAX_NODES]);
      expect(textPage).toEqual({
        scope: "selection",
        text: "東京📊",
        start: 0,
        totalCharacters: 5,
        nextStart: 3,
      });
      expect(observationId).toEqual(expect.any(String));
      expect(JSON.stringify(first)).not.toMatch(/Private opening|private tail|Report status/);
      const target = { observationId, elementIndex: 4 };
      for (const [tool, args] of [
        ["computer_snapshot", { observationId }],
        ["computer_snapshot", { observationId, includeImage: true }],
        ["computer_snapshot", { observationId, rootElementIndex: 4 }],
        ["computer_snapshot", { observationId, startElementIndex: 1 }],
        ["computer_click", target],
        ["computer_read_text", target],
        ["computer_screenshot", target],
        ["computer_wait", { visualChange: { observationId, imageId: "old" } }],
      ] as const) {
        const refused = yield* call(tool, args);
        expect(refused.isError, tool).toBe(true);
        expect(resultFields(refused).message).toMatch(/selection/i);
        expect(JSON.stringify(refused)).not.toMatch(/snapshot|private opening|private tail/i);
      }
      expect(scene.reads).toBe(1);
      expect(paths).toHaveLength(0);
      const next = { ...read, observationId, start: 3 };
      const last = yield* call("computer_read_text", next);
      expect(resultFields(last).textPage).toEqual({
        scope: "selection",
        text: "\n2",
        start: 3,
        totalCharacters: 5,
      });
      expect(JSON.stringify(last)).not.toMatch(/Private opening|private tail/);
      scene.replaceOther = true;
      const changed = yield* call("computer_read_text", next);
      expect(changed.isError).toBe(true);
      expect(JSON.stringify(changed)).not.toMatch(/Private opening|private tail/);
      expect(scene.fieldReads).toBe(2);
      scene.replaceOther = false;
      const { grant } = yield* computer.control({ op: "take", threadId, selector: app });
      yield* computer.control({
        op: "resume",
        threadId,
        selector: app,
        takeoverId: grant!.takeoverId!,
      });
      expect((yield* call("computer_read_text", next)).isError).toBe(true);
      expect(scene.fieldReads).toBe(2);
      expect(inputs).toHaveLength(0);
      expect(paths).toHaveLength(0);
    }),
);

it.effect(
  "pages a small selection near the end of a long document without widening field access",
  () =>
    Effect.gen(function* () {
      const { call, scene, paths, inputs } = yield* fixture();
      scene.focusedField = true;
      const selected = "東京📊\nLast";
      const privateText = "Private 💡 ".repeat(20_000);
      const start = privateText.length;
      scene.selection = { start, end: start + selected.length };
      scene.fieldValue = (privateText + selected).padEnd(MAX_SELECTION_FIELD_LENGTH, "X");
      const request = { selectionOnly: true, maxCharacters: 3 };
      const first = yield* call("computer_read_text", request);
      expect(first.isError).toBe(false);
      const { observationId, textPage } = resultFields(first);
      expect(textPage).toEqual({
        text: "東京📊",
        scope: "selection",
        start: 0,
        totalCharacters: 8,
        nextStart: 3,
      });
      const rest = yield* call("computer_read_text", {
        selectionOnly: true,
        observationId,
        start: 3,
      });
      expect(resultFields(rest).textPage).toEqual({
        text: "\nLast",
        scope: "selection",
        start: 3,
        totalCharacters: 8,
      });
      expect(JSON.stringify([first, rest])).not.toMatch(/Private|XXX|fieldLength|250000|220000/);
      scene.fieldValue += "x";
      expect((yield* call("computer_read_text", request)).isError).toBe(true);
      scene.fieldValue = privateText;
      scene.selection = { start: 0, end: 10_001 };
      expect((yield* call("computer_read_text", request)).isError).toBe(true);
      const full = resultFields(yield* call("computer_snapshot", { query: "Report status" }));
      const field = yield* call("computer_read_text", {
        observationId: full.observationId,
        elementIndex: 4,
      });
      expect(field.isError).toBe(true);
      expect(scene.fieldReads).toBe(5);
      expect(paths).toHaveLength(0);
      expect(inputs).toHaveLength(0);
    }),
);

it.effect("keeps a private selection request narrow under focus changes and incomplete reads", () =>
  Effect.gen(function* () {
    const { call, scene, inputs, paths } = yield* fixture();
    scene.fieldValue = "Never return this (focused) or this";
    scene.selection = { start: 6, end: 12 };
    const read = { selectionOnly: true };
    for (const args of [{}, { ...read, start: 2 }, { ...read, observationId: "other-selection" }]) {
      expect((yield* call("computer_read_text", args)).isError).toBe(true);
    }
    expect(scene.reads).toBe(0);
    const reject = () =>
      call("computer_read_text", read).pipe(
        Effect.map((result) => {
          expect(result.isError).toBe(true);
          expect(JSON.stringify(result)).not.toMatch(
            /Never return|Report status|or this|snapshot|screenshot|retry/i,
          );
          expect(JSON.stringify(result)).toContain("No text was returned");
        }),
      );
    yield* reject();
    scene.focusedField = true;
    scene.duplicateFocus = true;
    yield* reject();
    scene.duplicateFocus = false;
    scene.truncated = true;
    yield* reject();
    expect(scene.fieldReads).toBe(0);
    scene.truncated = false;
    scene.lostFieldFocus = true;
    yield* reject();
    scene.lostFieldFocus = false;
    scene.blocked = true;
    yield* reject();
    scene.blocked = false;
    scene.selection = undefined;
    yield* reject();
    expect(scene.fieldReads).toBe(3);
    expect(inputs).toHaveLength(0);
    expect(paths).toHaveLength(0);
  }),
);

it.effect("rejects a changed selection even if the bridge reuses a field token", () =>
  Effect.gen(function* () {
    const { call, scene } = yield* fixture();
    const read = { selectionOnly: true, maxCharacters: 2 };
    scene.focusedField = true;
    scene.labelCount = 720;
    scene.fieldOffset = 700;
    for (const change of ["range", "field"]) {
      scene.fieldValue = "draft visible secret";
      scene.selection = { start: 6, end: 13 };
      const first = yield* call("computer_read_text", read);
      expect(resultFields(first).textPage).toMatchObject({ text: "vi", nextStart: 2 });
      const next = { ...read, start: 2, observationId: resultFields(first).observationId };
      if (change === "range") scene.selection = { start: 14, end: 20 };
      else scene.fieldValue = "draft private secret";
      const result = yield* call("computer_read_text", next);
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toMatch(/secret|draft|private|snapshot/i);
      const reads = scene.fieldReads;
      scene.fieldValue = "draft visible secret";
      scene.selection = { start: 6, end: 13 };
      expect((yield* call("computer_read_text", next)).isError).toBe(true);
      expect(scene.fieldReads).toBe(reads);
    }
  }),
);

it.effect("pages through one observed field and leaves the current indexes available", () =>
  Effect.gen(function* () {
    const { call, inputs, scene, computer, paths } = yield* fixture();
    const prefix = "a".repeat(999);
    scene.fieldValue = prefix + "📊\n東京\t" + "end of draft";
    const { observationId } = resultFields(yield* call("computer_snapshot"));
    const target = { observationId, elementIndex: 4 };
    const first = yield* call("computer_read_text", target);
    expect(first.isError).toBe(false);
    expect(resultFields(first)).toEqual({
      observationId,
      treeIsDiff: false,
      textPage: {
        scope: "field",
        text: prefix + "📊",
        start: 0,
        nextStart: 1000,
        totalCharacters: 1016,
      },
    });
    expect(JSON.stringify(first)).not.toContain("end of draft");
    const more = yield* call("computer_read_text", { ...target, start: 1000 });
    expect(resultFields(more).textPage).toEqual({
      scope: "field",
      text: "\n東京\tend of draft",
      start: 1000,
      totalCharacters: 1016,
    });
    const status = yield* computer.control({ op: "status", threadId });
    expect(status.lastAction).toEqual({ operation: "readText", state: "observed" });
    expect(JSON.stringify(status)).not.toContain("end of draft");
    expect(scene.reads).toBe(1);
    expect(scene.fieldReads).toBe(2);
    expect(paths).toHaveLength(0);
    expect(inputs).toHaveLength(0);
    expect((yield* call("computer_click", { observationId, elementIndex: 2 })).isError).toBe(false);
    expect((yield* call("computer_read_text", target)).isError).toBe(true);
    expect(scene.fieldReads).toBe(2);
  }),
);

it.effect("never widens an absent, malformed or changing selection to the full field", () =>
  Effect.gen(function* () {
    const { app, call, inputs, scene, computer } = yield* fixture();
    const before = "other text 💡";
    const selection = "選択📊\n2";
    scene.fieldValue = before + selection + "hidden tail";
    const { observationId } = resultFields(yield* call("computer_snapshot"));
    const target = { observationId, elementIndex: 4, selectionOnly: true };
    for (const range of [
      undefined,
      { start: 3, end: 3 },
      { start: -1, end: 1 },
      { start: 0, end: 999 },
      { start: before.length - 1, end: before.length + 1 },
      { start: 0, end: before.length - 1 },
    ]) {
      scene.selection = range;
      const refused = yield* call("computer_read_text", target);
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused)).not.toMatch(/other text|hidden tail|選択/);
    }
    scene.selection = { start: before.length, end: before.length + selection.length };
    const part = yield* call("computer_read_text", { ...target, maxCharacters: 3 });
    expect(resultFields(part).textPage).toEqual({
      scope: "selection",
      text: "選択📊",
      start: 0,
      nextStart: 3,
      totalCharacters: 5,
    });
    expect(JSON.stringify(part)).not.toMatch(/other text|hidden tail/);
    const rest = yield* call("computer_read_text", { ...target, start: 3 });
    expect(resultFields(rest).textPage).toEqual({
      scope: "selection",
      text: "\n2",
      start: 3,
      totalCharacters: 5,
    });
    scene.replaceOther = true;
    const changed = yield* call("computer_read_text", { ...target, start: 3 });
    expect(changed.isError).toBe(true);
    expect(JSON.stringify(changed)).not.toMatch(/other text|hidden tail|選択/);
    scene.replaceOther = false;
    const reads = scene.fieldReads;
    expect((yield* call("computer_read_text", target)).isError).toBe(true);
    yield* computer.control({ op: "take", threadId, selector: app });
    expect((yield* call("computer_read_text", target)).isError).toBe(true);
    expect(scene.fieldReads).toBe(reads);
    expect(inputs).toHaveLength(0);
  }),
);

it.effect("refuses hidden, ungranted and protected text without returning a partial draft", () =>
  Effect.gen(function* () {
    const { call, scene, inputs } = yield* fixture();
    scene.fieldValue = "private draft";
    const first = resultFields(yield* call("computer_snapshot", { query: "Export" }));
    const target = { observationId: first.observationId, elementIndex: 4 };
    expect((yield* call("computer_read_text", target)).isError).toBe(true);
    expect((yield* call("computer_read_text", { ...target, app: "Reports" })).isError).toBe(true);
    expect((yield* call("computer_read_text", { ...target, app: "window:other" })).isError).toBe(
      true,
    );
    expect(scene.fieldReads).toBe(0);
    const { observationId } = resultFields(yield* call("computer_snapshot"));
    scene.blocked = true;
    const result = yield* call("computer_read_text", { ...target, observationId });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).not.toContain("private draft");
    expect(scene.fieldReads).toBe(1);
    expect(inputs).toHaveLength(0);
  }),
);

it.effect("observes, targets and verifies one Retina window through the registered MCP tools", () =>
  Effect.gen(function* () {
    const { call, inputs, paths, scene, computer } = yield* fixture();
    const observed = yield* call("computer_snapshot", { region });
    const point = visualInput(observed);
    expect(resultFields(observed)).toMatchObject({
      screenshot: { width: 360, height: 200, region },
      windowSize: { width: 300, height: 160 },
    });
    expect((yield* call("computer_click", { ...point, x: 360 })).isError).toBe(true);
    expect((yield* call("computer_click", { ...point, foreground: false })).isError).toBe(true);
    expect(inputs).toHaveLength(0);
    scene.changeAfterClick = true;
    const action = yield* call("computer_click", { ...point, includeImage: true });
    const next = visualInput(action);
    expect(next.observationId).not.toBe(point.observationId);
    expect(resultFields(action)).toMatchObject({
      baseObservationId: point.observationId,
      treeIsDiff: true,
      tree: expect.stringContaining('Button "Exported"'),
      verification: expect.stringContaining("unverified"),
    });
    expect(inputs).toMatchObject([
      {
        op: "click",
        target: { kind: "point", x: 120, y: 70 },
        native: { foreground: true, scale: 2, title: window.title, frame: window.frame },
      },
    ]);
    expect((yield* computer.control({ op: "status", threadId })).lastAction).toEqual({
      operation: "click",
      state: "unverified",
    });
    expect((yield* call("computer_click", point)).isError).toBe(true);
    expect((yield* call("computer_click", { ...next, imageId: point.imageId })).isError).toBe(true);
    expect(inputs).toHaveLength(1);
    expect(paths).toHaveLength(3);
    expect(paths.some(existsSync)).toBe(false);
  }),
);

it.effect(
  "reports a canvas change in the same crop without treating pixel movement as success",
  () =>
    Effect.gen(function* () {
      const { call, inputs, paths, scene, computer } = yield* fixture();
      const point = visualInput(yield* call("computer_snapshot", { region }));
      scene.drawAfterClick = true;
      const painted = yield* call("computer_click", { ...point, includeImage: true });
      const next = visualInput(painted);
      expect(resultFields(painted)).toMatchObject({
        verificationState: "unverified",
        verification: expect.stringContaining("pixels changed"),
        screenshot: {
          width: 360,
          height: 200,
          region,
          changes: {
            baseImageId: point.imageId,
            changedTiles: 1,
            totalTiles: 84,
            pixelBounds: { x: 160, y: 96, width: 32, height: 32 },
          },
        },
      });
      expect(JSON.stringify(resultFields(painted))).not.toContain("digests");
      expect((yield* computer.control({ op: "status", threadId })).lastAction).toEqual({
        operation: "click",
        state: "unverified",
      });
      expect(inputs).toHaveLength(1);
      const unchanged = yield* call("computer_click", { ...next, includeImage: true });
      expect(resultFields(unchanged)).toMatchObject({
        verificationState: "unchanged",
        screenshot: { region, changes: { baseImageId: next.imageId, changedTiles: 0 } },
      });
      expect(inputs).toHaveLength(2);
      expect(paths.some(existsSync)).toBe(false);
    }),
);

it.live("a pixel action waits for a stable redraw and returns only the final crop", () =>
  Effect.gen(function* () {
    const { call, inputs, paths, scene, png, computer } = yield* fixture();
    const { observationId } = resultFields(yield* call("computer_snapshot"));
    const point = visualInput(
      yield* call("computer_screenshot", { observationId, elementIndex: 2 }),
    );
    png.data[0] = 0; // Outside this control.
    scene.animation = [255, 120, 35, 35]; // Recheck before input, then three samples.
    const action = yield* call("computer_click", {
      ...point,
      expect: { visualChange: { stable: true } },
    });
    const next = visualInput(action);
    expect(next.observationId).not.toBe(point.observationId);
    expect(next.imageId).not.toBe(point.imageId);
    expect(resultFields(action)).toMatchObject({
      action: "pressed",
      delivery: "foreground",
      verificationState: "unverified",
      verification: expect.stringContaining("Inspect"),
      note: expect.stringContaining("two consecutive"),
      screenshot: { region, changes: { baseImageId: point.imageId, changedTiles: 1 } },
    });
    const block = action.content[1];
    if (block?.type !== "image") throw new Error("Missing action crop");
    const image = PNG.sync.read(Buffer.from(block.data));
    expect(image.data[(image.width * 100 + 180) * 4]).toBe(35);
    expect(inputs).toHaveLength(1);
    expect(paths).toHaveLength(5);
    expect(paths.some(existsSync)).toBe(false);
    expect((yield* computer.control({ op: "status", threadId })).lastAction).toEqual({
      operation: "click",
      state: "unverified",
    });
    expect((yield* call("computer_click", point)).isError).toBe(true);
    expect(inputs).toHaveLength(1);
    expect((yield* call("computer_click", next)).isError).toBe(false);
    expect(inputs).toHaveLength(2);
  }),
);

it.effect(
  "a pixel action rejects ambiguous conditions and an already changed crop before input",
  () =>
    Effect.gen(function* () {
      const { call, inputs, paths, png } = yield* fixture();
      const point = visualInput(yield* call("computer_snapshot", { region }));
      const visualChange = { stable: true };
      for (const args of [
        { observationId: point.observationId, elementIndex: 2, expect: { visualChange } },
        { ...point, expect: { visualChange, text: "Ready" } },
        { ...point, expect: { visualChange, control: { label: "Ready" } } },
        { ...point, expect: { visualChange, absent: "Export" } },
      ]) {
        expect((yield* call("computer_click", args)).isError).toBe(true);
      }
      expect(paths).toHaveLength(1);
      // The target itself is still identical. A different tile in the crop has changed.
      png.data[(50 * png.width + 65) * 4] = 0;
      const refused = yield* call("computer_click", { ...point, expect: { visualChange } });
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused.content)).toContain("No input was sent");
      expect(paths).toHaveLength(2);
      expect(paths.some(existsSync)).toBe(false);
      expect(inputs).toHaveLength(0);
    }),
);

it.effect("a pixel action includes an immediate paint and refuses to watch a moved window", () =>
  Effect.gen(function* () {
    const { call, inputs, paths, scene } = yield* fixture();
    const point = visualInput(yield* call("computer_snapshot", { region }));
    const expected = { visualChange: {} };
    scene.drawAfterClick = true;
    const painted = yield* call("computer_click", { ...point, expect: expected });
    const next = visualInput(painted);
    expect(resultFields(painted)).toMatchObject({
      verificationState: "unverified",
      screenshot: { changes: { baseImageId: point.imageId, changedTiles: 1 } },
    });
    expect(paths).toHaveLength(3);
    scene.moveAfterClick = true;
    const moved = yield* call("computer_click", { ...next, expect: expected });
    expect(moved.isError).toBe(false);
    expect(resultFields(moved)).toMatchObject({
      action: "pressed",
      verificationState: "unverified",
      imageUnavailable: expect.stringContaining("window"),
    });
    expect(moved.content.map(({ type }) => type)).toEqual(["text"]);
    expect(inputs).toHaveLength(2);
    expect(paths).toHaveLength(4);
  }),
);

it.effect("keeps a whole-window image current after shrinking and growing the window", () =>
  Effect.gen(function* () {
    const { call, inputs, scene, paths } = yield* fixture();
    const initial = visualInput(yield* call("computer_snapshot", { includeImage: true }));
    // A changed sample is still a whole-window image, including on the next action.
    scene.drawOnCapture = 2;
    const watched = yield* call("computer_wait", {
      visualChange: { observationId: initial.observationId, imageId: initial.imageId },
    });
    let point = visualInput(watched);
    for (const size of [
      { width: 260, height: 140 },
      { width: 360, height: 200 },
    ]) {
      scene.resizeAfterClick = size;
      const action = yield* call("computer_click", { ...point, includeImage: true });
      const next = visualInput(action);
      const fields = resultFields(action);
      expect(fields).toMatchObject({
        windowSize: size,
        screenshot: {
          width: size.width * 2,
          height: size.height * 2,
          region: { x: 0, y: 0, ...size },
        },
      });
      expect(fields.screenshot).not.toHaveProperty("changes");
      expect(fields.screenshot).not.toHaveProperty("wholeWindow");
      expect((yield* call("computer_click", point)).isError).toBe(true);
      point = next;
    }
    const edge = yield* call("computer_click", { ...point, x: 719, y: 399 });
    expect(edge.isError).toBe(false);
    expect(inputs).toHaveLength(3);
    expect(inputs[2]).toMatchObject({ target: { kind: "point", x: 359, y: 199 } });
    expect(paths.some(existsSync)).toBe(false);
  }),
);

it.effect("never expands an explicit crop or treats a resize as visual evidence", () =>
  Effect.gen(function* () {
    const { call, inputs, scene, paths } = yield* fixture();
    // An explicit rectangle can happen to match the initial window exactly.
    const crop = { x: 0, y: 0, width: 300, height: 160 };
    const start = visualInput(yield* call("computer_snapshot", { region: crop }));
    scene.resizeAfterClick = { width: 360, height: 200 };
    const grew = yield* call("computer_click", { ...start, includeImage: true });
    expect(resultFields(grew).screenshot).toMatchObject({ region: crop, width: 600, height: 320 });
    expect(resultFields(grew).screenshot).not.toHaveProperty("changes");
    scene.resizeAfterClick = { width: 260, height: 140 };
    const shrank = yield* call("computer_click", { ...visualInput(grew), includeImage: true });
    expect(resultFields(shrank)).toMatchObject({
      action: "pressed",
      imageUnavailable: expect.stringMatching(/region|crop/i),
    });
    expect(shrank.content.map(({ type }) => type)).toEqual(["text"]);
    const next = visualInput(yield* call("computer_snapshot", { includeImage: true }));
    scene.resizeAfterClick = { width: 360, height: 200 };
    const captures = paths.length;
    const watched = yield* call("computer_click", { ...next, expect: { visualChange: {} } });
    expect(resultFields(watched)).toMatchObject({
      verificationState: "unverified",
      imageUnavailable: expect.stringContaining("window"),
    });
    expect(watched.content.map(({ type }) => type)).toEqual(["text"]);
    expect(inputs).toHaveLength(3);
    expect(paths).toHaveLength(captures + 1); // Recheck before input only.
    expect(paths.some(existsSync)).toBe(false);
  }),
);

it.live("a pixel action keeps its receipt on timeout and never replays input", () =>
  Effect.gen(function* () {
    const { call, inputs, paths, computer } = yield* fixture();
    const point = visualInput(yield* call("computer_snapshot", { region }));
    const action = yield* call("computer_scroll", {
      ...point,
      direction: "down",
      expect: { visualChange: {}, timeoutMs: 800 },
    });
    expect(action.isError).toBe(false);
    expect(resultFields(action)).toMatchObject({
      delivery: "foreground",
      verificationState: "unverified",
      verification: expect.stringContaining("Do not repeat"),
      imageUnavailable: expect.stringContaining("800 ms"),
    });
    expect(action.content.map(({ type }) => type)).toEqual(["text"]);
    expect((yield* computer.control({ op: "status", threadId })).lastAction).toEqual({
      operation: "scroll",
      state: "unverified",
    });
    expect(inputs).toHaveLength(1);
    expect(paths.length).toBeGreaterThan(2);
    expect(paths.some(existsSync)).toBe(false);
  }),
);

it.live("a pixel action yields immediately to takeover during the redraw", () =>
  Effect.gen(function* () {
    const { call, inputs, paths, computer, app, afterInputCapture } = yield* fixture();
    const point = visualInput(yield* call("computer_snapshot", { region }));
    const action = yield* call("computer_click", {
      ...point,
      expect: { visualChange: { stable: true } },
    }).pipe(Effect.forkChild);
    yield* Effect.promise(() => afterInputCapture);
    expect((yield* computer.control({ op: "status", threadId })).lastAction).toEqual({
      operation: "click",
      state: "verifying",
    });
    yield* computer.control({ op: "take", threadId, selector: app });
    const result = yield* Fiber.join(action);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("Do not repeat");
    expect(result.content.map(({ type }) => type)).toEqual(["text"]);
    expect(inputs).toHaveLength(1);
    expect(paths.some(existsSync)).toBe(false);
    expect((yield* computer.control({ op: "status", threadId })).lastAction).toBeUndefined();
  }),
);

it.live("waits for a delayed canvas update in the last crop and sends only the changed PNG", () =>
  Effect.gen(function* () {
    const { call, inputs, paths, scene, png } = yield* fixture();
    const point = visualInput(yield* call("computer_snapshot", { region }));
    const after = yield* call("computer_click", { ...point, includeImage: true });
    const { observationId, imageId } = visualInput(after);
    expect(resultFields(after).verificationState).toBe("unchanged");
    png.data[0] = 0; // Animation outside the crop should not end the wait.
    scene.drawOnCapture = paths.length + 2;
    const result = yield* call("computer_wait", { visualChange: { observationId, imageId } });
    const next = visualInput(result);
    expect(next.observationId).toBe(observationId);
    expect(next.imageId).not.toBe(imageId);
    expect(resultFields(result)).toMatchObject({
      note: expect.stringContaining("Inspect"),
      screenshot: {
        region,
        width: 360,
        height: 200,
        changes: {
          baseImageId: imageId,
          changedTiles: 1,
          pixelBounds: { x: 160, y: 96, width: 32, height: 32 },
        },
      },
    });
    expect(resultFields(result)).not.toHaveProperty("verificationState");
    expect(paths).toHaveLength(scene.drawOnCapture);
    expect(inputs).toHaveLength(1);
    expect((yield* call("computer_click", { ...next, imageId })).isError).toBe(true);
    expect((yield* call("computer_click", next)).isError).toBe(false);
    expect(inputs).toHaveLength(2);
    expect(paths.every((path) => !existsSync(dirname(dirname(path))))).toBe(true);
  }),
);

it.live("waits through an animation and a return to baseline before sharing a stable crop", () =>
  Effect.gen(function* () {
    const { call, paths, inputs, scene } = yield* fixture();
    const { observationId, imageId } = visualInput(yield* call("computer_snapshot", { region }));
    // The same transient frame on either side of the original image is not a match.
    scene.animation = [120, 255, 120, 15, 15];
    const result = yield* call("computer_wait", {
      visualChange: { observationId, imageId, stable: true },
    });
    const next = visualInput(result);
    expect(paths).toHaveLength(6);
    expect(resultFields(result)).toMatchObject({
      note: expect.stringContaining("two consecutive"),
      screenshot: { region, changes: { baseImageId: imageId, changedTiles: 1 } },
    });
    const block = result.content[1];
    if (block?.type !== "image") throw new Error("Expected a single stable frame");
    const image = PNG.sync.read(Buffer.from(block.data));
    expect(image.data[(image.width * 100 + 180) * 4]).toBe(15);
    expect(inputs).toHaveLength(0);
    expect((yield* call("computer_click", next)).isError).toBe(false);
    expect(inputs).toHaveLength(1);
    expect(paths.some(existsSync)).toBe(false);
  }),
);

it.live(
  "reports an unsettled redraw without exposing a transient image or claiming no change",
  () =>
    Effect.gen(function* () {
      const { call, paths, inputs, scene, computer } = yield* fixture();
      const { observationId, imageId } = visualInput(yield* call("computer_snapshot", { region }));
      scene.animation = [35, 255];
      const result = yield* call("computer_wait", {
        visualChange: { observationId, imageId, stable: true },
        timeoutMs: 950,
      });
      expect(result.isError).toBe(true);
      expect(result.content.map(({ type }) => type)).toEqual(["text"]);
      expect(JSON.stringify(result.content)).toContain("did not settle");
      expect((yield* computer.control({ op: "status", threadId })).lastAction).toEqual({
        operation: "screenshot",
        state: "unverified",
      });
      expect(inputs).toHaveLength(0);
      expect(paths.some(existsSync)).toBe(false);
    }),
);

it.live("limits a visual wait to the exact current image and never widens it on refusal", () =>
  Effect.gen(function* () {
    const { call, inputs, paths, scene } = yield* fixture();
    const { observationId, imageId } = visualInput(yield* call("computer_snapshot", { region }));
    const visualChange = { observationId, imageId };
    for (const condition of [
      { text: "Export", visualChange },
      { visualChange: { ...visualChange, imageId: "stale" } },
      { visualChange: { ...visualChange, observationId: "old" } },
    ]) {
      expect((yield* call("computer_wait", condition)).isError).toBe(true);
    }
    expect(paths).toHaveLength(1);
    scene.blocked = true;
    const refused = yield* call("computer_wait", { visualChange });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain("Protected control");
    expect(paths).toHaveLength(2);
    expect(paths.some(existsSync)).toBe(false);
    expect(inputs).toEqual([]);
  }),
);

it.live("stops polling on timeout without returning private unchanged frames", () =>
  Effect.gen(function* () {
    const { call, paths, inputs, computer } = yield* fixture();
    const { observationId, imageId } = visualInput(yield* call("computer_snapshot", { region }));
    const result = yield* call("computer_wait", {
      visualChange: { observationId, imageId },
      timeoutMs: 800,
    });
    expect(result.isError).toBe(true);
    expect(result.content.map(({ type }) => type)).toEqual(["text"]);
    expect(JSON.stringify(result.content)).toContain("Do not repeat");
    expect(paths.length).toBeGreaterThan(1);
    expect(paths.some(existsSync)).toBe(false);
    expect(inputs).toEqual([]);
    expect((yield* computer.control({ op: "status", threadId })).lastAction?.state).toBe(
      "unchanged",
    );
  }),
);

it.effect("never reports no change when the first comparison could not finish", () =>
  Effect.gen(function* () {
    const { call, paths, scene, secondCapture, computer } = yield* fixture();
    const { observationId, imageId } = visualInput(yield* call("computer_snapshot", { region }));
    scene.stallCapture = true;
    const wait = yield* call("computer_wait", {
      visualChange: { observationId, imageId },
      timeoutMs: 500,
    }).pipe(Effect.forkChild);
    yield* Effect.promise(() => secondCapture);
    yield* TestClock.adjust(501);
    expect((yield* Fiber.join(wait)).isError).toBe(true);
    expect(paths).toHaveLength(2);
    expect(paths.some(existsSync)).toBe(false);
    expect((yield* computer.control({ op: "status", threadId })).lastAction?.state).toBe(
      "unverified",
    );
    scene.stallCapture = false;
    visualInput(yield* call("computer_screenshot", { observationId, region }));
  }),
);

it.live("a visual wait yields to a newer screenshot without consuming it", () =>
  Effect.gen(function* () {
    const { call, paths, inputs, secondCapture } = yield* fixture();
    const { observationId, imageId } = visualInput(yield* call("computer_snapshot", { region }));
    const earlier = yield* call("computer_wait", {
      visualChange: { observationId, imageId },
      timeoutMs: 3000,
    }).pipe(Effect.forkChild);
    yield* Effect.promise(() => secondCapture);
    const latest = visualInput(yield* call("computer_screenshot", { observationId, region }));
    expect((yield* Fiber.join(earlier)).isError).toBe(true);
    expect((yield* call("computer_click", latest)).isError).toBe(false);
    expect(inputs).toHaveLength(1);
    expect(paths.some(existsSync)).toBe(false);
  }),
);

it.live("taking over cancels a visual wait and leaves no screenshot or input behind", () =>
  Effect.gen(function* () {
    const { call, paths, inputs, computer, app, secondCapture } = yield* fixture();
    const { observationId, imageId } = visualInput(yield* call("computer_snapshot", { region }));
    const waiting = yield* call("computer_wait", { visualChange: { observationId, imageId } }).pipe(
      Effect.forkChild,
    );
    yield* Effect.promise(() => secondCapture);
    expect((yield* computer.control({ op: "status", threadId })).lastAction).toEqual({
      operation: "screenshot",
      state: "verifying",
    });
    yield* computer.control({ op: "take", threadId, selector: app });
    expect((yield* Fiber.join(waiting)).isError).toBe(true);
    expect((yield* computer.control({ op: "status", threadId })).lastAction).toBeUndefined();
    expect(paths).toHaveLength(2);
    expect(paths.some(existsSync)).toBe(false);
    expect(inputs).toEqual([]);
  }),
);

it.effect("stops before input when a target changed, was replaced, or a human took control", () =>
  Effect.gen(function* () {
    const { call, inputs, paths, png, computer, app } = yield* fixture();
    const first = visualInput(yield* call("computer_snapshot", { region }));
    png.data[(140 * 600 + 240) * 4] = 0;
    const changed = yield* call("computer_click", first);
    expect(changed.isError).toBe(true);
    expect(JSON.stringify(changed.content)).toContain("No input was sent");
    expect((yield* call("computer_click", first)).isError).toBe(true);
    const second = visualInput(yield* call("computer_snapshot", { includeImage: true }));
    const third = visualInput(
      yield* call("computer_screenshot", {
        observationId: second.observationId,
        region,
        save: false,
      }),
    );
    expect((yield* call("computer_click", second)).isError).toBe(true);
    yield* computer.control({ op: "take", threadId, selector: app });
    expect((yield* call("computer_click", third)).isError).toBe(true);
    expect(inputs).toEqual([]);
    expect(paths.some(existsSync)).toBe(false);
  }),
);

it.effect(
  "keeps action evidence on a blocked capture and reports an unchanged accessibility press",
  () =>
    Effect.gen(function* () {
      const { call, inputs, paths, scene } = yield* fixture();
      const snap = yield* call("computer_snapshot", { query: "Export" });
      expect(snap.content).toHaveLength(1);
      scene.blocked = true;
      const pressed = yield* call("computer_click", {
        observationId: resultFields(snap).observationId,
        elementIndex: 2,
        includeImage: true,
      });
      expect(pressed.isError).toBe(false);
      expect(pressed.content).toHaveLength(1);
      expect(pressed.structuredContent).toMatchObject({
        treeIsDiff: false,
        tree: expect.stringContaining("Label 23"),
        verification: expect.stringContaining("suspected no-op"),
        imageUnavailable: expect.stringContaining("Protected"),
      });
      const shot = yield* call("computer_screenshot", {
        observationId: resultFields(pressed).observationId,
      });
      expect(shot.isError).toBe(true);
      expect(shot.content).toHaveLength(1);
      expect(inputs).toHaveLength(1);
      expect(paths.some(existsSync)).toBe(false);
    }),
);

it.live("zooms to one presented control, watches its exact crop, then maps a pixel click", () =>
  Effect.gen(function* () {
    const { call, paths, inputs, scene, png } = yield* fixture();
    const { observationId } = resultFields(yield* call("computer_snapshot", { query: "Export" }));
    png.data[0] = 0;
    const shot = yield* call("computer_screenshot", { observationId, elementIndex: 2 });
    const point = visualInput(shot);
    expect(resultFields(shot)).toMatchObject({
      observationId,
      screenshot: { width: 360, height: 200, region },
    });
    const block = shot.content[1];
    if (block?.type !== "image") throw new Error("Missing close-up");
    expect(PNG.sync.read(Buffer.from(block.data)).data[0]).toBe(255);
    scene.drawOnCapture = 2;
    const updated = yield* call("computer_wait", {
      visualChange: { observationId, imageId: point.imageId },
    });
    expect(resultFields(updated)).toMatchObject({
      screenshot: { region, changes: { changedTiles: 1 } },
    });
    expect((yield* call("computer_click", visualInput(updated))).isError).toBe(false);
    expect(inputs).toMatchObject([{ op: "click", target: { kind: "point", x: 120, y: 70 } }]);
    expect(paths).toHaveLength(3);
    expect(paths.some(existsSync)).toBe(false);
  }),
);

it.live("zooms into a control by PNG pixels, then waits and clicks with the new image ID", () =>
  Effect.gen(function* () {
    const { call, paths, inputs, scene } = yield* fixture();
    const { observationId } = resultFields(yield* call("computer_snapshot", { query: "Export" }));
    const original = visualInput(
      yield* call("computer_screenshot", { observationId, elementIndex: 2 }),
    );
    const box = { x: 132, y: 64, width: 96, height: 72 };
    const shot = yield* call("computer_screenshot", {
      observationId,
      imageId: original.imageId,
      region: box,
    });
    const zoomed = visualInput(shot);
    expect(zoomed.imageId).not.toBe(original.imageId);
    const crop = { x: 96, y: 52, width: 48, height: 36 };
    expect(resultFields(shot)).toMatchObject({
      observationId,
      screenshot: { width: 96, height: 72, region: crop },
    });
    expect((yield* call("computer_click", original)).isError).toBe(true);
    scene.drawOnCapture = 3;
    const update = yield* call("computer_wait", {
      visualChange: { observationId, imageId: zoomed.imageId },
    });
    expect(resultFields(update)).toMatchObject({
      screenshot: { region: crop, changes: { changedTiles: 1 } },
    });
    const next = visualInput(update);
    const final = yield* call("computer_click", { ...next, x: 48, y: 36 });
    expect(final.isError).toBe(false);
    expect(inputs).toMatchObject([
      {
        op: "click",
        target: { kind: "point", x: 120, y: 70 },
        native: { imageElementIndex: 2, elements: { 2: "Button" } },
      },
    ]);
    expect(paths).toHaveLength(4);
    expect(paths.some(existsSync)).toBe(false);
  }),
);

it.effect(
  "rejects an ambiguous, oversized or stale pixel zoom without losing the current PNG",
  () =>
    Effect.gen(function* () {
      const { call, paths, inputs } = yield* fixture();
      const { observationId, imageId } = visualInput(yield* call("computer_snapshot", { region }));
      const box = { x: 2, y: 2, width: 350, height: 194 };
      for (const invalid of [
        { observationId, imageId },
        { observationId, imageId, region: box, elementIndex: 2 },
        { observationId, imageId, region: { ...box, width: 359 } },
        { observationId, imageId: "stale", region: box },
        { observationId: "stale", imageId, region: box },
      ])
        expect((yield* call("computer_screenshot", invalid)).isError).toBe(true);
      expect(paths).toHaveLength(1);
      const shot = yield* call("computer_screenshot", { observationId, imageId, region: box });
      expect(resultFields(shot)).toMatchObject({
        screenshot: { width: 350, height: 194, region: { x: 31, y: 21, width: 175, height: 97 } },
      });
      expect(
        (yield* call("computer_screenshot", { observationId, imageId, region: box })).isError,
      ).toBe(true);
      expect(paths).toHaveLength(2);
      expect(inputs).toHaveLength(0);
    }),
);

it.effect(
  "maps a nested 4K zoom from overview pixels to a single original window point",
  () =>
    Effect.gen(function* () {
      const { call, png, paths, inputs } = yield* fixture({ width: 1920, height: 1080 });
      // The last two pixels fall in the last window unit. Start with a
      // downsampled overview, then request the original pixels twice.
      png.data.writeUInt32BE(0x426dbdff, png.data.length - 4);
      const overview = yield* call("computer_snapshot", { includeImage: true });
      const { observationId, imageId } = visualInput(overview);
      expect(resultFields(overview)).toMatchObject({ screenshot: { width: 1600, height: 900 } });
      const first = yield* call("computer_screenshot", {
        observationId,
        imageId,
        region: { x: 1500, y: 850, width: 100, height: 50 },
      });
      const current = visualInput(first);
      expect(resultFields(first)).toMatchObject({
        screenshot: {
          width: 240,
          height: 120,
          region: { x: 1800, y: 1020, width: 120, height: 60 },
        },
      });
      const corner = yield* call("computer_screenshot", {
        observationId,
        imageId: current.imageId,
        region: { x: 231, y: 111, width: 9, height: 9 },
      });
      const point = visualInput(corner);
      expect(resultFields(corner)).toMatchObject({
        screenshot: { width: 10, height: 10, region: { x: 1915, y: 1075, width: 5, height: 5 } },
      });
      const image = corner.content[1];
      if (image?.type !== "image") throw new Error("Missing corner crop");
      const { data } = PNG.sync.read(Buffer.from(image.data));
      expect(data.readUInt32BE(data.length - 4)).toBe(0x426dbdff);
      expect((yield* call("computer_click", { ...point, x: 9, y: 9 })).isError).toBe(false);
      expect(inputs).toMatchObject([{ op: "click", target: { kind: "point", x: 1919, y: 1079 } }]);
      expect(paths).toHaveLength(4);
      expect(paths.some(existsSync)).toBe(false);
    }),
  15_000,
);

it.effect("discards a saved zoom when the native PNG scale changes under the same window", () =>
  Effect.gen(function* () {
    const { call, png, inputs, paths } = yield* fixture();
    const original = visualInput(yield* call("computer_snapshot", { includeImage: true }));
    png.width /= 2;
    png.height /= 2;
    png.data = png.data.subarray(0, png.width * png.height * 4);
    const refused = yield* call("computer_screenshot", {
      observationId: original.observationId,
      imageId: original.imageId,
      region,
      save: true,
    });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain("image size changed");
    expect(refused.content.map(({ type }) => type)).toEqual(["text"]);
    expect((yield* call("computer_click", original)).isError).toBe(true);
    expect(paths).toHaveLength(2);
    expect(paths.some((path) => existsSync(dirname(dirname(path))))).toBe(false);
    expect(inputs).toHaveLength(0);
  }),
);

it.effect("allows only one of two competing zooms to consume the same PNG", () =>
  Effect.gen(function* () {
    const { call, inputs, paths } = yield* fixture();
    const { observationId, imageId } = visualInput(
      yield* call("computer_snapshot", { includeImage: true }),
    );
    const requests = [20, 40].map((x) =>
      call("computer_screenshot", {
        observationId,
        imageId,
        region: { x, y: 16, width: 80, height: 60 },
      }),
    );
    const results = yield* Effect.all(requests, { concurrency: "unbounded" });
    expect(results.filter((result) => result.isError)).toHaveLength(1);
    const winner = results.findIndex((result) => !result.isError);
    const point = visualInput(results[winner]!);
    expect(paths).toHaveLength(2);
    expect((yield* call("computer_click", { ...point, x: 40, y: 30 })).isError).toBe(false);
    expect(inputs).toMatchObject([
      { op: "click", target: { kind: "point", x: winner === 0 ? 30 : 40, y: 23 } },
    ]);
    expect(paths.some(existsSync)).toBe(false);
  }),
);

it.effect("rejects an ambiguous, unseen or stale close-up before capture", () =>
  Effect.gen(function* () {
    const { call, paths, inputs } = yield* fixture();
    const { observationId } = resultFields(yield* call("computer_snapshot", { query: "Export" }));
    for (const target of [
      { observationId, elementIndex: 2, region },
      { observationId, elementIndex: 3 },
      { observationId: "stale", elementIndex: 2 },
    ])
      expect((yield* call("computer_screenshot", target)).isError).toBe(true);
    for (const elementIndex of [0, 2.5, 1501]) {
      const error = yield* call("computer_screenshot", { observationId, elementIndex }).pipe(
        Effect.flip,
      );
      expect(error).toMatchObject({
        _tag: "InvalidParams",
        message: expect.stringContaining("elementIndex"),
      });
    }
    expect(paths).toHaveLength(0);
    expect(inputs).toHaveLength(0);
  }),
);

it.effect("never widens a close-up when the control has missing or off-window bounds", () =>
  Effect.gen(function* () {
    const { call, scene, paths } = yield* fixture();
    for (const bounds of [
      undefined,
      { x: 50, y: 120, width: 25, height: 20 },
      { x: -80, y: 134, width: 0, height: 20 },
    ]) {
      const { observationId } = resultFields(yield* call("computer_snapshot"));
      scene.controlFrame = bounds;
      const result = yield* call("computer_screenshot", { observationId, elementIndex: 2 });
      expect(result.isError).toBe(true);
      expect(result.content.map(({ type }) => type)).toEqual(["text"]);
    }
    expect(paths.some(existsSync)).toBe(false);
    scene.controlFrame = { x: -255.1, y: 130.6, width: 50, height: 20.8 };
    const { observationId } = resultFields(yield* call("computer_snapshot"));
    const shot = yield* call("computer_screenshot", { observationId, elementIndex: 2 });
    expect(resultFields(shot)).toMatchObject({
      screenshot: { region: { x: 0, y: 11, width: 44, height: 20 }, width: 88, height: 40 },
    });
  }),
);

it.live(
  "rechecks control bounds before following a close-up even when every pixel stayed white",
  () =>
    Effect.gen(function* () {
      const { call, inputs, scene, paths } = yield* fixture();
      for (const follow of ["wait", "click", "zoom", "click after zoom"]) {
        const { observationId } = resultFields(yield* call("computer_snapshot"));
        let point = visualInput(
          yield* call("computer_screenshot", { observationId, elementIndex: 2 }),
        );
        const region = { x: 12, y: 10, width: 320, height: 160 };
        if (follow === "click after zoom")
          point = visualInput(
            yield* call("computer_screenshot", { observationId, imageId: point.imageId, region }),
          );
        scene.controlFrame = { ...scene.controlFrame!, x: scene.controlFrame!.x + 2 };
        const refused =
          follow === "zoom"
            ? yield* call("computer_screenshot", { observationId, imageId: point.imageId, region })
            : follow.startsWith("click")
              ? yield* call("computer_click", point)
              : yield* call("computer_wait", {
                  visualChange: { observationId, imageId: point.imageId },
                  timeoutMs: 1000,
                });
        expect(refused.isError).toBe(true);
        expect(JSON.stringify(refused.content)).not.toContain("within 1000 ms");
        expect(refused.content.map(({ type }) => type)).toEqual(["text"]);
      }
      expect(inputs).toHaveLength(0);
      expect(paths.some(existsSync)).toBe(false);
    }),
);

it.effect("returns an inline screenshot by default and removes the private capture directory", () =>
  Effect.gen(function* () {
    const { call, paths } = yield* fixture();
    const snap = yield* call("computer_snapshot");
    const shot = yield* call("computer_screenshot", {
      observationId: resultFields(snap).observationId,
      region,
    });
    const fields = resultFields(shot);
    try {
      visualInput(shot);
      expect(fields).not.toHaveProperty("path");
      expect(paths).toHaveLength(1);
      expect(existsSync(dirname(dirname(paths[0]!)))).toBe(false);
    } finally {
      if (typeof fields.path === "string")
        yield* Effect.promise(() =>
          rm(dirname(fields.path as string), { recursive: true, force: true }),
        );
    }
  }),
);

it.effect("keeps a direct control capture inline and rejects scopes on legacy app selectors", () =>
  Effect.gen(function* () {
    const { app, computer, call, paths } = yield* fixture();
    const { observationId } = resultFields(yield* call("computer_snapshot"));
    const target = { kind: "attachment" as const, selector: app };
    const options = { elementIndex: 2 };
    const capture = yield* computer.screenshot(target, threadId, String(observationId), options);
    try {
      expect(capture.path).toBeUndefined();
      expect(capture.screenshot?.region).toEqual(region);
      const legacy = yield* computer
        .screenshot({ kind: "name", query: "Reports" }, threadId, String(observationId), options)
        .pipe(Effect.flip);
      expect(legacy.code).toBe("window_grant_required");
      expect(paths).toHaveLength(1);
      expect(existsSync(dirname(dirname(paths[0]!)))).toBe(false);
    } finally {
      if (capture.path)
        yield* Effect.promise(() => rm(dirname(capture.path!), { recursive: true, force: true }));
    }
  }),
);

it.effect("preserves explicitly saved images, retaining only the requested crop", () =>
  Effect.gen(function* () {
    const { call } = yield* fixture();
    const snap = yield* call("computer_snapshot");
    const shot = yield* call("computer_screenshot", {
      observationId: resultFields(snap).observationId,
      region,
      save: true,
    });
    const path = resultFields(shot).path as string;
    expect(path).toBeTruthy();
    try {
      visualInput(shot);
      const png = PNG.sync.read(yield* Effect.promise(() => readFile(path)));
      expect([png.width, png.height]).toEqual([360, 200]);
    } finally {
      yield* Effect.promise(() => rm(dirname(path), { recursive: true, force: true }));
    }
  }),
);

it.effect(
  "pages the same observation, refuses unseen indexes, and invalidates the page after a click",
  () =>
    Effect.gen(function* () {
      const { call, scene, inputs } = yield* fixture();
      scene.labelCount = 140;
      const first = resultFields(yield* call("computer_snapshot", { query: "Label" }));
      expect(first).toMatchObject({ nextElementIndex: 63, matchCount: 140, truncated: false });
      const observationId = first.observationId;
      const click = { elementIndex: 90, observationId };
      expect((yield* call("computer_click", click)).isError).toBe(true);
      expect(inputs).toHaveLength(0);
      const page = { query: "Label", observationId, startElementIndex: first.nextElementIndex };
      const second = resultFields(yield* call("computer_snapshot", page));
      expect(second).toMatchObject({ observationId, nextElementIndex: 123 });
      expect(second.matchingIndexes).toContain(90);
      expect(scene.reads).toBe(1);
      const result = resultFields(yield* call("computer_click", click));
      expect(result.treeIsDiff).toBe(false);
      expect(inputs).toHaveLength(1);
      expect((yield* call("computer_snapshot", page)).isError).toBe(true);
      expect(scene.reads).toBe(1);
    }),
);

it.effect("recovers hidden keyboard focus from the same observation after a filtered wait", () =>
  Effect.gen(function* () {
    const { call, scene, inputs } = yield* fixture();
    const waiting = resultFields(yield* call("computer_wait", { text: "Label 0" }));
    const { observationId, focusedElementIndex } = waiting;
    expect(focusedElementIndex).toBe(2);
    expect(waiting.tree).not.toContain("Export");
    const press = () => call("computer_key", { observationId, key: "Return", foreground: true });
    for (const refused of [
      yield* press(),
      yield* call("computer_type", { observationId, text: "draft" }),
    ]) {
      expect(refused.isError).toBe(true);
      const { message } = resultFields(refused);
      expect(message).toContain("computer_snapshot");
      expect(message).toContain("observationId");
      expect(message).toContain("startElementIndex=2");
      expect(message).toContain("without filters");
    }
    expect(inputs).toHaveLength(0);
    const revealed = resultFields(
      yield* call("computer_snapshot", { observationId, startElementIndex: focusedElementIndex }),
    );
    expect(revealed.observationId).toBe(observationId);
    expect(revealed.tree).toContain('2 Button "Export"');
    expect(scene.reads).toBe(1);
    expect((yield* press()).isError).toBe(false);
    expect(inputs).toMatchObject([{ op: "key", native: { focused: "Button" } }]);
  }),
);

it.effect("restricts a filtered subtree to the controls shown, including focus", () =>
  Effect.gen(function* () {
    const { call, inputs } = yield* fixture();
    const first = resultFields(yield* call("computer_snapshot"));
    const filtered = resultFields(
      yield* call("computer_snapshot", {
        observationId: first.observationId,
        rootElementIndex: 1,
        query: "Label",
      }),
    );
    const { observationId } = filtered;
    expect(filtered.tree).not.toContain("Export");
    const press = () => call("computer_click", { observationId, elementIndex: 2 });
    expect((yield* press()).isError).toBe(true);
    const refused = yield* call("computer_key", { observationId, key: "Return", foreground: true });
    expect(refused.isError).toBe(true);
    expect(resultFields(refused).message).toContain("startElementIndex=2");
    expect(inputs).toHaveLength(0);
    const revealed = resultFields(
      yield* call("computer_snapshot", {
        observationId,
        startElementIndex: 1,
        query: "Export",
      }),
    );
    expect(revealed.matchingIndexes).toEqual([2]);
    expect((yield* press()).isError).toBe(false);
    expect(inputs).toHaveLength(1);
  }),
);

it.effect("requests a full observation when keyboard focus is outside the cached subtree", () =>
  Effect.gen(function* () {
    const { call, inputs } = yield* fixture();
    const first = resultFields(yield* call("computer_snapshot"));
    const sub = resultFields(
      yield* call("computer_snapshot", { observationId: first.observationId, rootElementIndex: 3 }),
    );
    const refused = yield* call("computer_key", {
      observationId: sub.observationId,
      key: "Return",
      foreground: true,
    });
    expect(refused.isError).toBe(true);
    expect(resultFields(refused).message).toContain("full window");
    expect(resultFields(refused).message).not.toContain("startElementIndex");
    expect(inputs).toHaveLength(0);
  }),
);

it.effect("rotates the observation on a subtree and binds the indexes it actually returned", () =>
  Effect.gen(function* () {
    const { call, inputs } = yield* fixture();
    const first = resultFields(yield* call("computer_snapshot"));
    const sub = resultFields(
      yield* call("computer_snapshot", {
        observationId: first.observationId,
        rootElementIndex: 2,
      }),
    );
    expect(sub.observationId).not.toEqual(first.observationId);
    expect(sub.elementCount).toBe(1);
    expect(
      (yield* call("computer_click", { observationId: first.observationId, elementIndex: 2 }))
        .isError,
    ).toBe(true);
    expect(
      (yield* call("computer_click", { observationId: sub.observationId, elementIndex: 3 }))
        .isError,
    ).toBe(true);
    const clicked = resultFields(
      yield* call("computer_click", { observationId: sub.observationId, elementIndex: 2 }),
    );
    expect(clicked).toMatchObject({ treeIsDiff: false, verificationState: "unverified" });
    expect(inputs).toHaveLength(1);
  }),
);

it.effect(
  "shows a full observation when a different same-label control was replaced alongside a change",
  () =>
    Effect.gen(function* () {
      const { call, scene } = yield* fixture();
      const first = resultFields(yield* call("computer_snapshot"));
      scene.replaceOther = true;
      scene.changeAfterClick = true;
      const clicked = resultFields(
        yield* call("computer_click", { observationId: first.observationId, elementIndex: 2 }),
      );
      expect(clicked).toMatchObject({ treeIsDiff: false, verificationState: "unverified" });
      expect(clicked.tree).toContain('Button "Exported"');
      expect(clicked.tree).toContain('StaticText "Label 1"');
      expect(JSON.stringify(clicked)).not.toContain("replacement-control");
    }),
);

it.effect(
  "finds a named button, sends once, and verifies a delayed result with fresh evidence",
  () =>
    Effect.gen(function* () {
      const { call, scene, inputs, computer } = yield* fixture();
      const control = { role: "Button", label: "Export", state: "enabled" };
      const first = resultFields(yield* call("computer_snapshot", { control }));
      expect(first.matchingIndexes).toEqual([2]);
      // Initial view, live precondition, then two follow-up observations.
      scene.changeOnRead = 4;
      const action = yield* call("computer_click", {
        observationId: first.observationId,
        elementIndex: 2,
        expect: { control: { ...control, label: "Exported" } },
      }).pipe(Effect.forkChild);
      yield* TestClock.adjust(400);
      expect(inputs).toHaveLength(1);
      expect((yield* computer.control({ threadId, op: "status" })).lastAction).toEqual({
        operation: "click",
        state: "verifying",
      });
      yield* TestClock.adjust(500);
      const clicked = resultFields(yield* Fiber.join(action));
      expect(clicked).toMatchObject({
        verificationState: "verified",
        matchingIndexes: [2],
        matchCount: 1,
        verification: expect.stringContaining("requested condition"),
        tree: expect.stringContaining('Button "Exported"'),
      });
      expect(clicked.observationId).not.toBe(first.observationId);
      expect(inputs).toHaveLength(1);
      expect(scene.reads).toBe(4);
      expect((yield* computer.control({ threadId, op: "status" })).lastAction).toEqual({
        operation: "click",
        state: "verified",
      });
    }),
);

it.effect(
  "checks stable accessibility outcomes twice without repeating input when success flickers",
  () =>
    Effect.gen(function* () {
      const { call, scene, inputs, computer } = yield* fixture();
      scene.changeAfterClick = true;
      const { observationId } = resultFields(yield* call("computer_snapshot"));
      const action = yield* call("computer_click", {
        observationId,
        elementIndex: 2,
        expect: { control: { role: "button", label: "Exported" }, stable: true },
      }).pipe(Effect.forkChild);
      yield* TestClock.adjust(100);
      expect(inputs).toHaveLength(1);
      const status = computer.control({ threadId, op: "status" });
      expect((yield* status).lastAction?.state).toBe("verifying");
      scene.button = "Exporting";
      yield* TestClock.adjust(300);
      scene.button = "Exported";
      yield* TestClock.adjust(350);
      expect((yield* status).lastAction?.state).toBe("verifying");
      scene.status = "Changing unrelated clock";
      yield* TestClock.adjust(350);
      const result = resultFields(yield* Fiber.join(action));
      expect(result.verificationState).toBe("verified");
      expect(result.verification).toContain("two consecutive");
      expect(scene.reads).toBe(5);
      expect(inputs).toHaveLength(1);
      expect((yield* status).lastAction).toEqual({ operation: "click", state: "verified" });
    }),
);

it.effect("tracks a uniquely identified result when unrelated rows renumber it", () =>
  Effect.gen(function* () {
    const { call, scene, inputs } = yield* fixture();
    scene.fieldValue = "Ready";
    scene.fieldReference = "persistent-status-field";
    const pending = yield* call("computer_wait", {
      control: { label: "Report status", value: "Ready" },
      stable: true,
      timeoutMs: 500,
    }).pipe(Effect.forkChild);
    yield* TestClock.adjust(100);
    scene.fieldOffset++;
    yield* TestClock.adjust(500);
    const result = yield* Fiber.join(pending);
    expect(result.isError).toBe(false);
    const { observationId, matchingIndexes } = resultFields(result);
    expect(matchingIndexes).toEqual([5]);
    expect(scene.reads).toBe(2);
    expect((yield* call("computer_read_text", { observationId, elementIndex: 4 })).isError).toBe(
      true,
    );
    expect(
      resultFields(yield* call("computer_read_text", { observationId, elementIndex: 5 })).textPage,
    ).toMatchObject({ text: "Ready" });
    expect(inputs).toHaveLength(0);
  }),
);

it.effect("refuses renumbered evidence when the native reference identifies multiple fields", () =>
  Effect.gen(function* () {
    const { call, scene } = yield* fixture();
    scene.fieldValue = "Ready";
    scene.fieldReference = "Label 6";
    const pending = yield* call("computer_wait", {
      control: { label: "Report status", value: "Ready" },
      stable: true,
      timeoutMs: 500,
    }).pipe(Effect.forkChild);
    yield* TestClock.adjust(100);
    scene.fieldOffset++;
    yield* TestClock.adjust(500);
    expect((yield* Fiber.join(pending)).isError).toBe(true);
    expect(scene.reads).toBe(2);
  }),
);

it.effect("stable waits restart when a different native control has the same visible value", () =>
  Effect.gen(function* () {
    const { call, scene, inputs, computer } = yield* fixture();
    scene.fieldValue = "Ready";
    const waiting = yield* call("computer_wait", {
      control: { label: "Report status", value: "Ready" },
      stable: true,
    }).pipe(Effect.forkChild);
    yield* TestClock.adjust(100);
    scene.replaceOther = true;
    yield* TestClock.adjust(300);
    expect((yield* computer.control({ threadId, op: "status" })).lastAction?.state).toBe(
      "verifying",
    );
    yield* TestClock.adjust(350);
    const result = resultFields(yield* Fiber.join(waiting));
    expect(result.note).toContain("two consecutive");
    expect(result.matchingIndexes).toEqual([4]);
    expect(scene.reads).toBe(3);
    expect(inputs).toHaveLength(0);
    expect(JSON.stringify(result)).not.toContain("replacement-control");
  }),
);

it.effect(
  "does not certify a fleeting match, a missing observation or one incomplete absence check",
  () =>
    Effect.gen(function* () {
      const { call, scene, inputs } = yield* fixture();
      const { observationId } = resultFields(yield* call("computer_snapshot"));
      scene.changeOnRead = 3;
      const action = yield* call("computer_click", {
        observationId,
        elementIndex: 2,
        expect: { text: "Exported", stable: true, timeoutMs: 500 },
      }).pipe(Effect.forkChild);
      yield* TestClock.adjust(600);
      const result = resultFields(yield* Fiber.join(action));
      expect(result.verificationState).toBe("unverified");
      expect(result.verification).toContain("Do not repeat");
      expect(inputs).toHaveLength(1);
      for (const issue of ["missing", "partial"] as const) {
        const waiting = yield* call("computer_wait", {
          absent: "Working",
          stable: true,
          timeoutMs: 900,
        }).pipe(Effect.forkChild);
        yield* TestClock.adjust(100);
        if (issue === "partial") scene.truncated = true;
        else scene.missingOnRead = scene.reads + 1;
        yield* TestClock.adjust(300);
        scene.truncated = false;
        yield* TestClock.adjust(600);
        expect((yield* Fiber.join(waiting)).isError).toBe(true);
      }
      expect(inputs).toHaveLength(1);
    }),
);

it.effect(
  "does not report no change when the same branch was unreadable on both sides of a click",
  () =>
    Effect.gen(function* () {
      const { call, scene, inputs, computer } = yield* fixture();
      scene.truncated = true;
      const { observationId } = resultFields(yield* call("computer_snapshot"));
      expect((yield* computer.control({ threadId, op: "status" })).incompleteView).toBe(true);
      const result = resultFields(
        yield* call("computer_click", { observationId, elementIndex: 2 }),
      );
      expect(result).toMatchObject({
        verificationState: "unverified",
        truncated: true,
        treeIsDiff: false,
      });
      expect(result.verification).not.toMatch(/no-op|tree changed|did not change/);
      expect((yield* computer.control({ threadId, op: "status" })).lastAction).toEqual({
        operation: "click",
        state: "unverified",
      });
      expect(inputs).toHaveLength(1);
    }),
);

it.effect("does not send an action if the expected result appeared after observation", () =>
  Effect.gen(function* () {
    const { call, inputs, scene } = yield* fixture();
    for (const change of ["complete", "truncated"]) {
      scene.status = "Working";
      scene.truncated = false;
      const first = resultFields(yield* call("computer_snapshot", { query: "Export" }));
      if (change === "complete") scene.status = "Report ready";
      else scene.truncated = true;
      const result = yield* call("computer_click", {
        observationId: first.observationId,
        elementIndex: 2,
        expect: { text: "Report ready", stable: true },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain("No input was sent");
      expect(inputs).toHaveLength(0);
      expect(
        (yield* call("computer_click", {
          observationId: first.observationId,
          elementIndex: 2,
        })).isError,
      ).toBe(true);
    }
    expect(inputs).toHaveLength(0);
  }),
);

it.effect("requires positive evidence before acting to remove text from a clipped view", () =>
  Effect.gen(function* () {
    const { call, inputs, scene } = yield* fixture();
    scene.status = "a".repeat(100) + "...";
    const first = resultFields(yield* call("computer_snapshot"));
    scene.status = "All done";
    const result = yield* call("computer_click", {
      observationId: first.observationId,
      elementIndex: 2,
      expect: { absent: "Saving" },
    });
    expect(result.isError).toBe(true);
    expect(inputs).toHaveLength(0);
  }),
);

it.effect(
  "stops on a hidden result at either preflight and accepts a precise control instead",
  () =>
    Effect.gen(function* () {
      const { call, inputs, scene } = yield* fixture();
      const clipped = "a".repeat(100) + "...";
      scene.changeAfterClick = true;
      for (const before of [clipped, "Pending"]) {
        scene.status = before;
        const { observationId } = resultFields(yield* call("computer_snapshot"));
        scene.status = clipped;
        const result = yield* call("computer_click", {
          observationId,
          elementIndex: 2,
          expect: { text: "Exported" },
        });
        expect(result.isError).toBe(true);
        expect(JSON.stringify(result.content)).toContain("No input was sent");
        expect(inputs).toHaveLength(0);
      }
      const { observationId } = resultFields(yield* call("computer_snapshot"));
      const precise = resultFields(
        yield* call("computer_click", {
          observationId,
          elementIndex: 2,
          expect: { control: { role: "Button", label: "Exported" } },
        }),
      );
      expect(precise.verificationState).toBe("verified");
      expect(inputs).toHaveLength(1);
    }),
);

it.effect("widens an exhausted accessibility read locally to find a late result", () =>
  Effect.gen(function* () {
    const { call, scene, inputs, readLimits } = yield* fixture();
    scene.labelCount = 910;
    const waiting = yield* call("computer_wait", {
      text: "Label 901",
      timeoutMs: 1000,
      stable: true,
    }).pipe(Effect.forkChild);
    yield* TestClock.adjust(1100);
    const result = yield* Fiber.join(waiting);
    expect(result.isError).toBe(false);
    expect(resultFields(result)).toMatchObject({ matchingIndexes: [904], truncated: false });
    expect(readLimits).toEqual([600, MAX_MAX_NODES, MAX_MAX_NODES]);
    expect(inputs).toHaveLength(0);
  }),
);

it.effect(
  "widens only the observation when an action expands the window past its previous size",
  () =>
    Effect.gen(function* () {
      const { call, scene, inputs, readLimits } = yield* fixture();
      scene.expandAfterClick = 910;
      const { observationId } = resultFields(yield* call("computer_snapshot"));
      const action = yield* call("computer_click", {
        observationId,
        elementIndex: 2,
        expect: { text: "Label 901", stable: true, timeoutMs: 1000 },
      }).pipe(Effect.forkChild);
      yield* TestClock.adjust(1100);
      const result = resultFields(yield* Fiber.join(action));
      expect(result).toMatchObject({
        matchingIndexes: [904],
        truncated: false,
        verificationState: "verified",
      });
      expect(inputs).toHaveLength(1);
      expect(readLimits).toEqual([400, 400, MAX_MAX_NODES, MAX_MAX_NODES]);
    }),
);

it.effect("keeps deeper observation limits for actions, subtrees and waits", () =>
  Effect.gen(function* () {
    const { call, inputs, scene, readLimits } = yield* fixture();
    scene.labelCount = 760;
    const first = resultFields(
      yield* call("computer_snapshot", { maxNodes: 800, query: "Export" }),
    );
    const sub = resultFields(
      yield* call("computer_snapshot", {
        observationId: first.observationId,
        rootElementIndex: 2,
      }),
    );
    resultFields(
      yield* call("computer_click", { observationId: sub.observationId, elementIndex: 2 }),
    );
    resultFields(yield* call("computer_wait", { text: "Label 700" }));
    expect(readLimits).toEqual([800, 800, 800]);
    expect(inputs).toMatchObject([{ op: "click", maxNodes: 800 }]);
  }),
);

it.effect(
  "shows the verified outcome beyond the first page and only grants the displayed controls",
  () =>
    Effect.gen(function* () {
      const { call, inputs, scene } = yield* fixture();
      scene.labelCount = 760;
      scene.fieldOffset = 700;
      scene.fieldValue = "Preparing";
      const first = resultFields(yield* call("computer_snapshot", { maxNodes: 800 }));
      expect(first.nextElementIndex).toBeLessThan(703);
      expect(first.tree).not.toContain("Report status");
      const clicked = resultFields(
        yield* call("computer_click", {
          observationId: first.observationId,
          elementIndex: 2,
          expect: { control: { label: "Report status", value: "Ready" } },
        }),
      );
      expect(clicked).toMatchObject({
        verificationState: "verified",
        matchingIndexes: [703],
        matchCount: 1,
        treeIsDiff: false,
        tree: expect.stringContaining('703 TextField "Report status" value="Ready"'),
      });
      expect(clicked.tree).toContain("1 Window");
      expect(clicked.tree).not.toContain("Label 400");
      const observationId = clicked.observationId;
      const unseen = { observationId, elementIndex: 403 };
      expect((yield* call("computer_click", unseen)).isError).toBe(true);
      const page = resultFields(
        yield* call("computer_snapshot", { observationId, startElementIndex: 403 }),
      );
      expect(page.tree).toContain('403 StaticText "Label 400"');
      expect(scene.reads).toBe(2);
      expect(inputs).toHaveLength(1);
      expect((yield* call("computer_click", { observationId, elementIndex: 703 })).isError).toBe(
        false,
      );
    }),
);

it.effect("verifies a specific status field without accepting the same text elsewhere", () =>
  Effect.gen(function* () {
    const { call, inputs, scene } = yield* fixture();
    scene.status = "Ready";
    scene.fieldValue = "Preparing";
    const control = { role: "TextField", label: "Report status", value: "Ready" };
    const { observationId } = resultFields(yield* call("computer_snapshot"));
    const result = resultFields(
      yield* call("computer_click", {
        observationId,
        elementIndex: 2,
        expect: { control },
      }),
    );
    expect(result.verificationState).toBe("verified");
    expect(result.matchingIndexes).toEqual([4]);
    expect(resultFields(yield* call("computer_wait", { control })).matchingIndexes).toEqual([4]);
    expect(inputs).toHaveLength(1);
  }),
);

it.effect("keeps a semantic wait pending until the requested state appears or times out", () =>
  Effect.gen(function* () {
    const { call, computer, scene, inputs } = yield* fixture();
    const status = computer.control({ threadId, op: "status" });
    scene.changeOnRead = 3;
    const waiting = yield* call("computer_wait", { text: "Exported" }).pipe(Effect.forkChild);
    yield* TestClock.adjust(400);
    expect(scene.reads).toBe(2);
    expect((yield* status).lastAction).toEqual({ operation: "snapshot", state: "verifying" });
    yield* TestClock.adjust(400);
    expect(resultFields(yield* Fiber.join(waiting)).matchingIndexes).toEqual([2]);
    expect((yield* status).lastAction).toEqual({ operation: "snapshot", state: "verified" });
    const timeout = yield* call("computer_wait", { text: "Pending", timeoutMs: 500 }).pipe(
      Effect.forkChild,
    );
    yield* TestClock.adjust(600);
    expect((yield* Fiber.join(timeout)).isError).toBe(true);
    expect((yield* status).lastAction).toEqual({ operation: "snapshot", state: "unverified" });
    expect(inputs).toHaveLength(0);
  }),
);

it.effect(
  "settles a cancelled window check without revealing its condition or retaining a pending state",
  () =>
    Effect.gen(function* () {
      const { call, computer, app } = yield* fixture();
      const status = computer.control({ threadId, op: "status" });
      const wait = () =>
        call("computer_wait", { text: "Private pending text" }).pipe(Effect.forkChild);
      const interrupted = yield* wait();
      yield* TestClock.adjust(100);
      expect((yield* status).lastAction).toEqual({ operation: "snapshot", state: "verifying" });
      yield* Fiber.interrupt(interrupted);
      expect((yield* status).lastAction).toEqual({ operation: "snapshot", state: "unverified" });
      const withdrawn = yield* wait();
      yield* TestClock.adjust(100);
      yield* computer.control({ threadId, op: "take", selector: app });
      expect((yield* Fiber.join(withdrawn)).isError).toBe(true);
      expect((yield* status).lastAction).toBeUndefined();
    }),
);

it.effect("never replaces a newer observation when a wait missed its first sample", () =>
  Effect.gen(function* () {
    const { call, scene, computer } = yield* fixture();
    scene.missingOnRead = 1;
    const waiting = yield* call("computer_wait", { text: "Pending", timeoutMs: 500 }).pipe(
      Effect.forkChild,
    );
    yield* TestClock.adjust(100);
    expect(scene.reads).toBe(1);
    const { observationId } = resultFields(yield* call("computer_snapshot"));
    yield* TestClock.adjust(500);
    expect((yield* Fiber.join(waiting)).isError).toBe(true);
    expect(scene.reads).toBe(2);
    expect((yield* computer.control({ threadId, op: "status" })).lastAction).toEqual({
      operation: "snapshot",
      state: "observed",
    });
    expect((yield* call("computer_click", { observationId, elementIndex: 2 })).isError).toBe(false);
  }),
);

it.effect("does not let an older wait supersede a newer user-visible snapshot", () =>
  Effect.gen(function* () {
    const { call, inputs, scene } = yield* fixture();
    const earlier = yield* call("computer_wait", { text: "Not here", timeoutMs: 500 }).pipe(
      Effect.forkChild,
    );
    yield* TestClock.adjust(100);
    expect(scene.reads).toBe(1);
    const { observationId } = resultFields(yield* call("computer_snapshot"));
    yield* TestClock.adjust(500);
    expect((yield* Fiber.join(earlier)).isError).toBe(true);
    expect(scene.reads).toBe(2);
    expect((yield* call("computer_click", { observationId, elementIndex: 2 })).isError).toBe(false);
    expect(inputs).toHaveLength(1);
  }),
);

it.effect("refuses invalid, incomplete or already-true expectations before input", () =>
  Effect.gen(function* () {
    const { call, scene, inputs } = yield* fixture();
    const first = resultFields(yield* call("computer_snapshot"));
    for (const condition of [
      {},
      { text: "Export" },
      { control: { state: "enabled" } },
      { absent: "Pending" },
    ]) {
      const result = yield* call("computer_click", {
        observationId: first.observationId,
        elementIndex: 2,
        expect: condition,
      });
      expect(result.isError).toBe(true);
    }
    scene.truncated = true;
    const partial = resultFields(yield* call("computer_snapshot"));
    const result = yield* call("computer_click", {
      observationId: partial.observationId,
      elementIndex: 2,
      expect: { text: "Exported" },
    });
    expect(result.isError).toBe(true);
    expect(inputs).toEqual([]);
  }),
);

it.effect(
  "reports timed-out expectations without losing delivery evidence or repeating input",
  () =>
    Effect.gen(function* () {
      const { call, inputs, scene } = yield* fixture();
      const first = resultFields(yield* call("computer_snapshot"));
      const action = yield* call("computer_click", {
        observationId: first.observationId,
        elementIndex: 2,
        expect: { text: "Exported", timeoutMs: 500 },
      }).pipe(Effect.forkChild);
      yield* TestClock.adjust(600);
      const clicked = resultFields(yield* Fiber.join(action));
      expect(clicked).toMatchObject({
        delivery: "background",
        verificationState: "unchanged",
        verification: expect.stringContaining("Do not repeat"),
      });
      expect(inputs).toHaveLength(1);
      expect(scene.reads).toBe(3);
      expect(clicked.observationId).not.toBe(first.observationId);
      expect(
        (yield* call("computer_click", { observationId: first.observationId, elementIndex: 2 }))
          .isError,
      ).toBe(true);
      expect(inputs).toHaveLength(1);
    }),
);

it.effect("clears an interrupted verification without claiming that the input failed", () =>
  Effect.gen(function* () {
    const { call, inputs, computer } = yield* fixture();
    const first = resultFields(yield* call("computer_snapshot"));
    const action = yield* call("computer_click", {
      observationId: first.observationId,
      elementIndex: 2,
      expect: { text: "Exported" },
    }).pipe(Effect.forkChild);
    yield* TestClock.adjust(400);
    yield* Fiber.interrupt(action);
    expect((yield* computer.control({ threadId, op: "status" })).lastAction).toEqual({
      operation: "click",
      state: "unverified",
    });
    expect(inputs).toHaveLength(1);
  }),
);

it.effect("interrupts an in-progress check at takeover without delivering a second input", () =>
  Effect.gen(function* () {
    const { call, inputs, computer, app } = yield* fixture();
    const first = resultFields(yield* call("computer_snapshot"));
    const action = yield* call("computer_click", {
      observationId: first.observationId,
      elementIndex: 2,
      expect: { text: "Exported" },
    }).pipe(Effect.forkChild);
    yield* TestClock.adjust(100);
    expect(inputs).toHaveLength(1);
    yield* computer.control({ op: "take", threadId, selector: app });
    const stopped = yield* Fiber.join(action);
    expect(stopped.isError).toBe(true);
    expect(JSON.stringify(stopped.content)).toContain("Do not repeat");
    expect(inputs).toHaveLength(1);
    expect((yield* computer.control({ threadId, op: "status" })).lastAction).toBeUndefined();
  }),
);

it.effect(
  "does not invent an observation when the runtime confirms delivery but cannot read the window",
  () =>
    Effect.gen(function* () {
      const { call, inputs, scene, paths } = yield* fixture();
      const first = resultFields(yield* call("computer_snapshot"));
      scene.noReadback = true;
      const clicked = resultFields(
        yield* call("computer_click", {
          observationId: first.observationId,
          elementIndex: 2,
          expect: { text: "Exported" },
          includeImage: true,
        }),
      );
      expect(clicked).toMatchObject({ delivery: "background", verificationState: "unverified" });
      expect(clicked.observationId).toBeUndefined();
      expect(inputs).toHaveLength(1);
      expect(paths).toEqual([]);
    }),
);

it.effect("delivers one decodable PNG through authenticated HTTP and honors a live disable", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { app, services, inputs, paths } = yield* fixture();
      const auth = HttpRouter.middleware<{ provides: McpInvocationContext }>()(
        makeMcpAuthMiddleware,
      ).layer;
      const routes = McpServer.layerHttp({
        protocols: [McpProtocol.v2025_06_18],
        name: "Tabs",
        version: "test",
        path: "/mcp",
      }).pipe(
        Layer.provide(auth),
        Layer.provide(
          Layer.mock(McpSessionRegistry)({
            resolve: (raw) => Effect.succeed(raw === "fixture-session" ? invocation : undefined),
          }),
        ),
        Layer.provide(Layer.succeedContext(services)),
      );
      const registered = layerComputerToolkit.pipe(
        Layer.provideMerge(routes),
        Layer.provide(Layer.succeedContext(services)),
      ) as Layer.Layer<McpServer.McpServer, unknown, HttpRouter.HttpRouter>;
      yield* HttpRouter.serve(registered, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.build,
      );
      const server = yield* HttpServer.HttpServer;
      if (server.address._tag !== "TcpAddress") throw new Error("Expected TCP HTTP server");
      const url = new URL("http://127.0.0.1:" + server.address.port + "/mcp");
      const sdk = yield* Effect.acquireRelease(
        Effect.sync(() => new Client({ name: "tabs-computer-test", version: "1" })),
        (client) => Effect.promise(() => client.close()),
      );
      yield* Effect.tryPromise(() =>
        sdk.connect(
          new StreamableHTTPClientTransport(url, {
            requestInit: { headers: { Authorization: "Bearer fixture-session" } },
          }) as Parameters<Client["connect"]>[0],
        ),
      );
      const list = () => Effect.tryPromise(() => sdk.listTools());
      const initial = yield* list();
      expect(initial.tools.filter((tool) => tool.name.startsWith("computer_"))).toHaveLength(15);
      for (const name of [
        "computer_snapshot",
        "computer_read_text",
        "computer_screenshot",
        "computer_click",
        "computer_wait",
      ]) {
        expect(initial.tools.find((tool) => tool.name === name)?.outputSchema).toBeUndefined();
      }
      const execute = () =>
        Effect.tryPromise(() =>
          sdk.callTool({
            name: "computer_snapshot",
            arguments: { app, region },
          }),
        );
      const result = yield* execute();
      expect(result.isError).not.toBe(true);
      const content = result.content;
      if (!Array.isArray(content)) throw new Error("Expected MCP content blocks");
      expect(content.map((block) => block.type)).toEqual(["text", "image"]);
      expect(content[1]?.mimeType).toBe("image/png");
      const png = PNG.sync.read(Buffer.from(content[1]?.data, "base64"));
      expect([png.width, png.height]).toEqual([360, 200]);
      expect(result.structuredContent).toBeUndefined();
      expect(JSON.parse(content[0]?.text)).toMatchObject({
        observationId: expect.any(String),
        screenshot: { width: 360, height: 200, imageId: expect.any(String), region },
      });
      expect(content[0]?.text).not.toContain("iVBOR");
      const current = Context.get(services, Settings.ServerSettingsService);
      yield* current.updateSettings({ computerUseEnabled: false });
      expect((yield* list()).tools.some((tool) => tool.name.startsWith("computer_"))).toBe(false);
      expect((yield* execute()).isError).toBe(true);
      expect(inputs).toHaveLength(0);
      expect(paths).toHaveLength(1);
      expect(paths.some(existsSync)).toBe(false);
    }),
  ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
