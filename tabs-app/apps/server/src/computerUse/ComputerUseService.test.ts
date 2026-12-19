import { expect, it } from "@effect/vitest";
import {
  DESKTOP_PHYSICAL_INPUT_STOPPED,
  DESKTOP_STOP_PHYSICAL_INPUT,
  NativeComputerCommand,
  NativeComputerState,
  ThreadId,
} from "@tabs/contracts";
import { EventEmitter } from "node:events";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import type { ComputerRequest } from "./commands.ts";
import * as ComputerUse from "./ComputerUseService.ts";

const tree = (status: string) =>
  [
    "App: Notes (com.apple.Notes, pid 7)",
    'Window: "A"',
    "",
    '1 Window "Notes"',
    `\t2 StaticText "${status}"`,
    ...Array.from(
      { length: 10 },
      (_, i) => `\t${3 + i} StaticText "padding line ${i} that keeps the tree long"`,
    ),
    "",
    "12 elements.",
  ].join("\n");

const reply = (status: string, id: string) =>
  JSON.stringify({
    ok: true,
    action: { path: "accessibility", detail: "pressed Button" },
    snapshot: {
      id,
      app: { name: "Notes", bundleId: "com.apple.Notes", pid: 7 },
      window: { title: "A", key: "index:0", frame: { x: 0, y: 0, width: 1, height: 1 } },
      treeText: tree(status),
      elementCount: 12,
      focusedElementIndex: null,
      truncated: false,
    },
  });

const make = (platform: NodeJS.Platform, replies: string[], seen: ComputerRequest[] = []) =>
  ComputerUse.make(async (request) => {
    seen.push(request);
    return { stdout: replies.shift() ?? "", stderr: "" };
  }, platform);

const click: ComputerRequest = {
  op: "click",
  app: { kind: "name", query: "Notes" },
  target: { kind: "element", index: 2 },
  clickCount: 1,
  button: "left",
  foreground: false,
  maxNodes: 400,
};

it.effect("only listens for the desktop parent's exact stop message for the service lifetime", () =>
  Effect.gen(function* () {
    const replies: unknown[] = [];
    const parent = Object.assign(new EventEmitter(), {
      send(message: unknown) {
        replies.push(message);
        return true;
      },
    });
    let count = 0;
    let revoked = false;
    const emit = () => parent.emit("message", DESKTOP_STOP_PHYSICAL_INPUT);
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* ComputerUse.listenForDesktopStop(
          {
            stopPhysicalInput: Effect.sync(() => ++count === 1),
            revokeAll: Effect.sync(() => {
              revoked = true;
            }),
          },
          parent,
        );
        parent.emit("message", { type: DESKTOP_STOP_PHYSICAL_INPUT });
        parent.emit("message", "other");
        expect(count).toBe(0);
        emit();
        expect(count).toBe(1);
        emit();
        expect(count).toBe(2);
        expect(replies).toEqual([DESKTOP_PHYSICAL_INPUT_STOPPED]);
        expect(revoked).toBe(false);
        parent.emit("disconnect");
        expect(revoked).toBe(true);
      }),
    );
    expect(parent.listenerCount("message")).toBe(0);
    expect(parent.listenerCount("disconnect")).toBe(0);
    emit();
    expect(count).toBe(2);
  }),
);

it.effect("never broadens a selection to a window, image or unfiltered native error", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread-selected");
    const window = {
      id: "test",
      pid: 7,
      title: "A",
      app: "Notes",
      frame: { x: 0, y: 0, width: 80, height: 60 },
    };
    for (const platform of ["darwin", "linux", "win32"] as const) {
      const seen: ComputerRequest[] = [];
      const computer = yield* make(
        platform,
        [
          JSON.stringify({ ok: true, windows: [window] }),
          JSON.stringify({
            ok: false,
            code: "stale_observation",
            message: "Sensitive diagnostic. Call computer_snapshot.",
          }),
        ],
        seen,
      );
      const { grant } = yield* computer.control({
        op: "attachReadOnly",
        threadId,
        reviewedWindow: window,
      });
      const app = { kind: "attachment" as const, selector: grant!.selector };
      const read = {
        op: "readText",
        app,
        selectionOnly: true,
        maxNodes: 400,
        start: 0,
        maxCharacters: 1000,
      } as const;
      expect(
        (yield* computer.execute(read, threadId, { includeImage: true }).pipe(Effect.flip)).code,
      ).toBe("invalid_argument");
      expect(seen).toHaveLength(1);
      const error = yield* computer.execute(read, threadId).pipe(Effect.flip);
      expect(error.message).toContain("No text was returned");
      expect(error.message).not.toMatch(/snapshot|Sensitive diagnostic/);
      expect(seen.map(({ op }) => op)).toEqual(["listWindows", "snapshot"]);
    }
  }),
);

it.effect("previews an exact selection locally without creating or reopening a window grant", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("review-only");
    const window = {
      id: "chosen",
      pid: 7,
      title: "Private document",
      app: "Notes",
      frame: { x: -10, y: 0, width: 80, height: 60 },
    };
    const sibling = { ...window, id: "other", frame: { ...window.frame, x: 100 } };
    const command = Schema.decodeUnknownSync(NativeComputerCommand)({
      op: "reviewSelection",
      threadId,
      reviewedWindow: window,
    });
    const list = JSON.stringify({ ok: true, windows: [sibling, window] });
    const snapshot = {
      id: "never-shared",
      app: { name: "Notes", bundleId: null, pid: 7 },
      window: { key: window.id, title: window.title, frame: window.frame },
      treeText: "1 Window\n\t2 Edit (focused)",
      focusedElementIndex: 2,
      selectionElementIndex: 2,
      elements: [null, "draft-with-range"],
      elementCount: 2,
      truncated: false,
    };
    const selectedText = "Crème 📊\r\n".repeat(1000);
    const fieldText = {
      selectedText,
      selection: { start: 50000, end: 50000 + selectedText.length },
      fieldLength: 100000,
    };
    for (const platform of ["darwin", "win32", "linux"] as const) {
      const seen: ComputerRequest[] = [];
      const computer = yield* make(
        platform,
        [
          list,
          list,
          JSON.stringify({ ok: true, snapshot }),
          JSON.stringify({ ok: true, fieldText }),
        ],
        seen,
      );
      const grant = yield* computer.control({
        op: "attachReadOnly",
        threadId,
        reviewedWindow: window,
      });
      const blocked = yield* computer.control(command).pipe(Effect.flip);
      expect(blocked.code).toBe("window_busy");
      expect(computer.grant(threadId)).toEqual(grant.grant);
      yield* computer.control({ op: "revoke", threadId });
      const result = yield* computer.control(command);
      expect(result).toEqual({
        grant: null,
        selectionPreview: { windowId: window.id, text: selectedText },
      });
      expect(Schema.encodeSync(NativeComputerState)(result)).toEqual(result);
      expect(yield* computer.control({ op: "status", threadId })).toEqual({ grant: null });
      expect(computer.grant(threadId)).toBeUndefined();
      expect(computer.windowAccess(threadId)).toBe("released");
      expect(seen.map((request) => request.op)).toEqual([
        "listWindows",
        "listWindows",
        "snapshot",
        "readText",
      ]);
      expect(seen.at(-1)).toMatchObject({
        op: "readText",
        app: { kind: "window", id: window.id },
        elementIndex: 2,
        selectionOnly: true,
        native: { focused: "draft-with-range", foreground: false, selectionScope: "review" },
      });
    }
    const inactive = {
      ...snapshot,
      treeText: "1 Window\n\t2 Edit (text selected)",
      focusedElementIndex: null,
    };
    for (const view of [
      inactive,
      { ...inactive, treeText: "1 Window (focused)\n\t2 Edit", focusedElementIndex: 1 },
    ]) {
      const seen: ComputerRequest[] = [];
      const computer = yield* make(
        "darwin",
        [
          list,
          JSON.stringify({ ok: true, snapshot: view }),
          JSON.stringify({ ok: true, fieldText }),
          list,
          JSON.stringify({ ok: true, snapshot: view }),
        ],
        seen,
      );
      expect(yield* computer.control(command)).toEqual({
        grant: null,
        selectionPreview: { windowId: window.id, text: selectedText },
      });
      expect(seen.slice(1).map(({ native }) => native?.selectionScope)).toEqual([
        "review",
        "review",
      ]);
      expect(seen.at(-1)?.native?.focused).toBeUndefined();
      // An agent never inherits the picker's inactive-window exception.
      const { grant } = yield* computer.control({
        op: "attachReadOnly",
        threadId,
        reviewedWindow: window,
      });
      yield* computer
        .execute(
          {
            op: "readText",
            app: { kind: "attachment", selector: grant!.selector },
            start: 0,
            maxCharacters: 50,
            maxNodes: 400,
            selectionOnly: true,
          },
          threadId,
        )
        .pipe(Effect.flip);
      expect(seen.at(-1)).toMatchObject({ op: "snapshot" });
      expect(seen.at(-1)?.native?.selectionScope).toBe("focused");
    }
    for (const [view, data] of [
      [{ ...snapshot, truncated: true }, undefined],
      [{ ...snapshot, truncated: undefined }, undefined],
      [{ ...snapshot, elementCount: 3 }, undefined],
      [{ ...snapshot, elements: { length: 2, 1: "draft-with-range" } }, undefined],
      [{ ...snapshot, app: null }, undefined],
      [{ ...snapshot, treeText: { private: "document" } }, undefined],
      [
        {
          ...snapshot,
          treeText: "1 Window\n\t2 Edit (focused)\n\n2 elements (snapshot incomplete).",
        },
        undefined,
      ],
      [{ ...snapshot, selectionElementIndex: null }, undefined],
      [{ ...snapshot, selectionElementIndex: 1 }, undefined],
      [{ ...inactive, focusedElementIndex: 2 }, undefined],
      [{ ...inactive, elements: ["duplicate", "duplicate"] }, undefined],
      [{ ...inactive, elements: ["other", "draft-with-range"] }, undefined],
      [
        {
          ...inactive,
          treeText: "1 Window\n\t2 Edit\n\t3 Button (focused)",
          focusedElementIndex: 3,
        },
        undefined,
      ],
      [
        { ...inactive, selectionElementIndex: 3, elements: ["root", "other", "invalid"] },
        undefined,
      ],
      [{ ...snapshot, window: { ...snapshot.window, key: sibling.id } }, undefined],
      [{ ...snapshot, window: { ...snapshot.window, title: "Private B" } }, undefined],
      [{ ...snapshot, window: { ...snapshot.window, frame: sibling.frame } }, undefined],
      [snapshot, { ok: true, fieldText: { ...fieldText, value: "Private" } }],
      [snapshot, { ok: false, code: "sensitive_field", message: "Private diagnostic" }],
      [snapshot, { ok: false, code: "Private diagnostic", message: "Private diagnostic" }],
    ] as const) {
      const seen: ComputerRequest[] = [];
      const computer = yield* make(
        "darwin",
        [list, JSON.stringify({ ok: true, snapshot: view }), JSON.stringify(data)],
        seen,
      );
      const failure = yield* computer.control(command).pipe(Effect.flip);
      expect([failure.code, failure.message].join(" ")).not.toMatch(/private|snapshot|Crème/i);
      expect(computer.grant(threadId)).toBeUndefined();
      expect(computer.windowAccess(threadId)).toBeUndefined();
      expect(seen).toHaveLength(data ? 3 : 2);
    }
  }),
);

it.effect("releases the reader and desktop gate after an interrupted preview", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("interrupted");
    const reviewedWindow = {
      id: "chosen",
      app: "Notes",
      title: "Draft",
      pid: 12,
      frame: { x: 0, y: 0, width: 80, height: 60 },
    };
    const seen: string[] = [];
    let cancelled = false;
    const computer = yield* ComputerUse.make(async (request, _, signal) => {
      seen.push(request.op);
      if (request.op === "snapshot") {
        await new Promise<void>((resolve) =>
          signal!.addEventListener(
            "abort",
            () => {
              cancelled = true;
              resolve();
            },
            { once: true },
          ),
        );
      }
      return { stdout: JSON.stringify({ ok: true, windows: [reviewedWindow] }), stderr: "" };
    }, "linux");
    const read = yield* computer
      .control({ op: "reviewSelection", threadId, reviewedWindow })
      .pipe(Effect.forkChild);
    yield* TestClock.adjust(1);
    expect(seen).toEqual(["listWindows", "snapshot"]);
    yield* Fiber.interrupt(read);
    expect(cancelled).toBe(true);
    expect(computer.windowAccess(threadId)).toBeUndefined();
    const fresh = yield* computer.control({ op: "list", threadId });
    expect(fresh).toMatchObject({ grant: null, windows: [reviewedWindow] });
    expect(seen).toEqual(["listWindows", "snapshot", "listWindows"]);
  }),
);

it.effect("returns only the confirmed Windows Edit selection through a read-only grant", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("windows-selected");
    const window = {
      id: "7:11:37",
      pid: 7,
      title: "A",
      app: "Notes",
      frame: { x: 0, y: 0, width: 80, height: 60 },
    };
    const seen: ComputerRequest[] = [];
    const prefix = "Private 💡 ";
    const selected = "東京📊";
    const value = prefix + selected + " tail";
    const snapshot = {
      id: "local-only",
      app: { name: window.app, bundleId: null, pid: window.pid },
      window: { title: window.title, key: window.id, frame: window.frame },
      treeText: 'App: Notes\nWindow: "A"\n\n1 Window\n\t2 Edit (focused)\n\n2 elements.',
      elements: [null, "draft-with-range"],
      elementCount: 2,
      focusedElementIndex: 2,
      selectionElementIndex: 2,
      truncated: false,
    };
    const selection = { start: prefix.length, end: prefix.length + selected.length };
    const excerpt = { selectedText: selected, fieldLength: value.length, selection };
    const malformed = [
      { value, selection },
      { ...excerpt, value },
      { ...excerpt, fieldLength: selection.end - 1 },
      { ...excerpt, selectedText: selected.slice(0, -1) },
      { ...excerpt, selectedText: "test\0" },
      { ...excerpt, selection: { start: 1.5, end: 5.5 } },
      "private diagnostic",
    ];
    const computer = yield* make(
      "win32",
      [
        JSON.stringify({ ok: true, windows: [window] }),
        // PowerShell may emit the same selection with fields in a different order.
        ...[
          excerpt,
          {
            selection: { end: selection.end, start: selection.start },
            fieldLength: value.length,
            selectedText: selected,
          },
          ...malformed,
        ].flatMap((fieldText) => [
          JSON.stringify({ ok: true, snapshot }),
          JSON.stringify({ ok: true, fieldText }),
        ]),
        ...[null, 1, undefined].map((selectionElementIndex) =>
          JSON.stringify({ ok: true, snapshot: { ...snapshot, selectionElementIndex } }),
        ),
      ],
      seen,
    );
    const { grant } = yield* computer.control({
      op: "attachReadOnly",
      threadId,
      reviewedWindow: window,
    });
    const read = {
      op: "readText",
      app: { kind: "attachment", selector: grant!.selector },
      selectionOnly: true,
      maxNodes: 400,
      start: 0,
      maxCharacters: 2,
    } as const;
    const outcome = yield* computer.execute(read, threadId);
    expect(outcome).toEqual({
      treeIsDiff: false,
      observationId: expect.any(String),
      textPage: { scope: "selection", text: "東京", start: 0, totalCharacters: 3, nextStart: 2 },
    });
    expect(seen.at(-1)).toMatchObject({
      op: "readText",
      elementIndex: 2,
      native: { focused: "draft-with-range", foreground: false, selectionScope: "focused" },
    });
    expect(seen.at(-2)).toMatchObject({
      op: "snapshot",
      native: { foreground: false, selectionScope: "focused" },
    });
    const last = yield* computer.execute({ ...read, start: 2 }, threadId, {
      observationId: outcome.observationId,
    });
    expect(last.textPage).toEqual({ scope: "selection", text: "📊", start: 2, totalCharacters: 3 });
    for (const _ of malformed) {
      const error = yield* computer.execute(read, threadId).pipe(Effect.flip);
      expect(error.message).toContain("No text was returned");
      expect(error.message).not.toMatch(/Private|tail|snapshot|東京/i);
    }
    for (const _ of [null, 1, undefined]) {
      const error = yield* computer.execute(read, threadId).pipe(Effect.flip);
      expect(error.message).toContain("No text was returned");
      expect(seen.at(-1)?.op).toBe("snapshot");
    }
  }),
);

it.effect("diffs action results against the previous snapshot of the same session", () =>
  Effect.gen(function* () {
    const computer = yield* make("darwin", [reply("Saved", "a"), reply("Saving", "b")]);
    const first = yield* computer.execute(click, "thread-1");
    expect(first.treeIsDiff).toBe(false);
    const second = yield* computer.execute(click, "thread-1");
    expect(second.treeIsDiff).toBe(true);
    expect(second.tree).toContain('~ \t2 StaticText "Saving"');
    expect(second.action).toBe("pressed Button");
  }),
);

it.effect("returns the full tree for an explicit snapshot", () =>
  Effect.gen(function* () {
    const computer = yield* make("darwin", [reply("Saved", "a"), reply("Saving", "b")]);
    const snapshot: ComputerRequest = {
      op: "snapshot",
      app: { kind: "name", query: "Notes" },
      maxNodes: 400,
    };
    yield* computer.execute(snapshot, "thread-1");
    const second = yield* computer.execute(snapshot, "thread-1");
    expect(second.treeIsDiff).toBe(false);
    expect(second.tree).toContain("padding line 9");
  }),
);

it.effect("keeps raw diagnostics out of window discovery and model-facing failures", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("private-error");
    for (const code of [
      "accessibility_error",
      "sensitive_field",
      "app_blocked",
      "action_not_supported",
      "permission_denied",
      "private-code",
      "constructor",
      "stderr",
      "exception",
    ]) {
      const service = yield* ComputerUse.make(async () => {
        if (code === "exception") throw new Error("private process output");
        return {
          stdout:
            code === "stderr"
              ? ""
              : JSON.stringify({
                  ok: false,
                  code,
                  message: "private name or field from another window",
                }),
          stderr: "private script error",
        };
      }, "darwin");
      const list = yield* service.control({ op: "list", threadId }).pipe(Effect.flip);
      const read = yield* service
        .execute({ op: "snapshot", app: { kind: "name", query: "Notes" }, maxNodes: 50 }, threadId)
        .pipe(Effect.flip);
      for (const failure of [list, read]) {
        expect(failure.code).toBe(
          ["private-code", "constructor", "stderr", "exception"].includes(code)
            ? "accessibility_error"
            : code,
        );
        expect(failure.message).not.toMatch(/private/);
        expect(failure.message.length).toBeGreaterThan(10);
      }
    }
  }),
);

it.effect("surfaces runtime failures with advice and refuses off macOS", () =>
  Effect.gen(function* () {
    const failing = yield* make("darwin", [
      JSON.stringify({ ok: false, code: "permission_denied", message: "No access." }),
    ]);
    const error = yield* failing.execute(click, "t").pipe(Effect.flip);
    expect(error.code).toBe("permission_denied");
    expect(error.message).toContain("System Settings");

    const seen: ComputerRequest[] = [];
    const linux = yield* make("freebsd", [], seen);
    const refused = yield* linux.execute(click, "t").pipe(Effect.flip);
    expect(refused.code).toBe("unsupported_capability");
    expect(seen).toEqual([]);
    expect((yield* linux.permissions).platformSupported).toBe(false);
  }),
);

it.effect("marks Windows and Wayland native control as preview", () =>
  Effect.gen(function* () {
    for (const session of ["windows", "wayland", "x11", "macos"]) {
      const capabilities = {
        session,
        windowSelection: true,
        accessibilityActions: true,
        windowCapture: session !== "wayland",
        foregroundInput: session !== "wayland",
        details: "Fixture capabilities.",
      };
      const platform = session === "windows" ? "win32" : session === "macos" ? "darwin" : "linux";
      const result = JSON.stringify({
        ok: true,
        permissions: { capabilities, accessibility: true, screenRecording: "unknown" },
      });
      const service = yield* make(platform, [result, result]);
      const state = yield* service.control({ op: "list", threadId: ThreadId.make("preview") });
      const status = yield* service.permissions;
      expect(state.capabilities?.maturity).toBe(status.maturity);
      expect(state.capabilities?.maturityNote).toBe(status.maturityNote);
      expect(state.capabilities?.details).toBe(capabilities.details);
    }
    const windows = yield* make("win32", [
      JSON.stringify({
        ok: true,
        permissions: { accessibility: true, screenRecording: "unknown" },
      }),
    ]);
    expect(yield* windows.permissions).toMatchObject({
      maturity: "preview",
      maturityNote: "Preview on Windows: not yet verified on a live desktop.",
    });
    const mac = yield* make("darwin", [
      JSON.stringify({
        ok: true,
        permissions: { accessibility: true, screenRecording: "granted" },
      }),
    ]);
    expect(yield* mac.permissions).toMatchObject({ maturity: "stable" });
  }),
);

it.effect(
  "includes the cost of native observation in wait deadlines and releases the desktop gate",
  () =>
    Effect.gen(function* () {
      let aborted = false;
      const seen: ComputerRequest[] = [];
      const computer = yield* ComputerUse.make(async (request, _, signal) => {
        seen.push(request);
        if (seen.length === 1)
          await new Promise<void>((resolve) => {
            signal!.addEventListener(
              "abort",
              () => {
                aborted = true;
                resolve();
              },
              { once: true },
            );
          });
        return { stdout: reply("Saved", "late"), stderr: "" };
      }, "darwin");
      const waiting = yield* computer
        .wait(click.app, { text: "Saved" }, 500)
        .pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust(499);
      expect(aborted).toBe(false);
      yield* TestClock.adjust(1);
      expect((yield* Fiber.join(waiting)).code).toBe("wait_timeout");
      expect(aborted).toBe(true);
      expect(seen).toHaveLength(1);
      const fresh = yield* computer.wait(click.app, { text: "Saved" });
      expect(fresh.matchingIndexes).toEqual([2]);
      expect(seen).toHaveLength(2);
    }),
);

it.effect("does not present a Linux runtime failure as a macOS permission prompt", () =>
  Effect.gen(function* () {
    const linux = yield* make("linux", [""]);
    expect(yield* linux.permissions).toMatchObject({
      platformSupported: true,
      runtimeAvailable: false,
    });
  }),
);
