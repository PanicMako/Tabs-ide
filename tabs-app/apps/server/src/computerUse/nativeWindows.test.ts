import { expect, it } from "@effect/vitest";
import {
  ThreadId,
  type NativeComputerCapabilities,
  type NativeWindowChoice,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import type { ComputerRequest } from "./commands.ts";
import { ComputerUseError } from "./ComputerUseError.ts";
import { NativeWindows } from "./nativeWindows.ts";
import type { RuntimeAction, RuntimeSnapshot, RuntimeSuccess } from "./runtimeResponse.ts";

const first = ThreadId.make("thread-1");
const second = ThreadId.make("thread-2");
const frame = { x: 160, y: 100, width: 1000, height: 600 };
const windowA: NativeWindowChoice = {
  id: "pid-42:birth:1",
  title: "Duplicate",
  app: "Fixture",
  pid: 42,
  frame,
};
const windowB: NativeWindowChoice = {
  ...windowA,
  id: "pid-42:birth:2",
  frame: { ...frame, x: -1200 },
};
type Desktop = "windows" | "macos" | "x11" | "wayland";

function setup(session: Desktop, keyboardFocus: "unique" | "missing" | "ambiguous" = "unique") {
  return Effect.gen(function* () {
    const gate = yield* Semaphore.make(1);
    const capabilities: NativeComputerCapabilities = {
      session,
      windowSelection: true,
      accessibilityActions: true,
      windowCapture: session !== "wayland",
      foregroundInput: session !== "wayland",
      details: `Simulated ${session}`,
    };
    let actual = windowB;
    let scale = session === "macos" ? 2 : session === "windows" ? 1.5 : 1;
    let control = "send-button-original";
    let focus = true;
    let overlay = false;
    let replacement = false;
    let truncated = false;
    let treeText = '1 Window\n\t2 Button "Send"';
    let snapshotWindow: NativeWindowChoice | undefined;
    let pause: ((signal: AbortSignal) => Promise<void>) | undefined;
    let pauseSnapshot: ((signal: AbortSignal) => Promise<void>) | undefined;
    let lostActionReply: string | undefined;
    let refusal: string | undefined;
    let physicalDelivery: RuntimeAction["delivery"] = "foreground";
    const packets: ComputerRequest[] = [];
    const sends: ComputerRequest[] = [];
    const makeSnapshot = (window: NativeWindowChoice): RuntimeSnapshot => ({
      id: "runtime-snapshot",
      window: { ...window, key: window.id },
      app: { name: window.app, bundleId: null, pid: window.pid },
      treeText,
      elementCount: 2,
      elements: [keyboardFocus === "ambiguous" ? control : "root", control],
      focusedElementIndex: keyboardFocus === "missing" ? null : 2,
      truncated,
      scale,
    });
    const permission = { accessibility: true, screenRecording: "unknown" as const, capabilities };
    const windows = new NativeWindows(
      (request, signal) =>
        Effect.gen(function* () {
          packets.push(request);
          if (request.op === "listWindows")
            return {
              ok: true,
              permissions: permission,
              windows: [windowA, windowB],
            } satisfies RuntimeSuccess;
          if (refusal)
            return yield* new ComputerUseError({ code: refusal, message: "Private app content" });
          if (!("app" in request) || request.app.kind !== "window")
            return yield* new ComputerUseError({
              code: "wrong_target",
              message: "Unexpected unscoped request.",
            });
          const target = request.app.id === windowA.id ? windowA : actual;
          if (target.id !== request.app.id || replacement)
            return yield* new ComputerUseError({
              code: "window_stale",
              message: "The window identity changed.",
            });
          if (request.op === "snapshot") {
            if (pauseSnapshot && signal) yield* Effect.promise(() => pauseSnapshot!(signal));
            return {
              ok: true,
              snapshot: makeSnapshot(snapshotWindow ?? target),
            } satisfies RuntimeSuccess;
          }
          if (request.op === "focusApp") return { ok: true } satisfies RuntimeSuccess;
          const stale =
            JSON.stringify(request.native?.frame) !== JSON.stringify(target.frame) ||
            request.native?.scale !== scale ||
            (request.native?.elements?.["2"] !== undefined &&
              request.native.elements["2"] !== control);
          if (stale)
            return yield* new ComputerUseError({
              code: "stale_observation",
              message: "Layout, display scale or element changed.",
            });
          if (request.op === "screenshot")
            return {
              ok: true,
              action: { path: "synthetic", detail: "fixture capture", delivery: "background" },
            } satisfies RuntimeSuccess;
          if (pause && signal) yield* Effect.promise(() => pause!(signal));
          if (request.native?.foreground && (!focus || overlay))
            return yield* new ComputerUseError({
              code: focus ? "target_occluded" : "focus_changed",
              message: "Physical input refused.",
            });
          if (signal?.aborted)
            return yield* new ComputerUseError({
              code: "user_turn",
              message: "Stopped before input.",
            });
          sends.push(request);
          if (lostActionReply) {
            treeText = '1 Window\n\t2 Button "Sent"';
            return yield* new ComputerUseError({
              code: lostActionReply,
              message: "The desktop runtime timed out.",
            });
          }
          const delivery = request.native?.foreground ? physicalDelivery : "background";
          return {
            ok: true,
            snapshot: makeSnapshot(target),
            action: {
              path: delivery === "foreground" ? "synthetic" : "accessibility",
              detail: "fixture action",
              ...(delivery ? { delivery } : {}),
            },
          } satisfies RuntimeSuccess;
        }),
      gate,
    );
    const review = (threadId: ThreadId, reviewedWindow: NativeWindowChoice) =>
      windows.control({ op: "list", threadId }).pipe(
        Effect.map(({ foregroundReviewId, grant }) => ({
          reviewedWindow,
          replaces: grant
            ? {
                selector: grant.selector,
                ...(grant.takeoverId ? { takeoverId: grant.takeoverId } : {}),
              }
            : null,
          ...(foregroundReviewId ? { foregroundReviewId } : {}),
        })),
      );
    const attach = (
      threadId = first,
      windowId = windowB.id,
      foreground = capabilities.foregroundInput,
    ) =>
      Effect.gen(function* () {
        const approval = foreground
          ? yield* review(threadId, windowId === windowA.id ? windowA : windowB)
          : {};
        return yield* windows.control({
          op: "attach",
          threadId,
          windowId,
          foreground,
          ...approval,
        });
      });
    const attachB = attach().pipe(
      Effect.map(({ grant }) => ({ kind: "attachment", selector: grant!.selector }) as const),
    );
    return {
      windows,
      packets,
      sends,
      review,
      attach,
      attachB,
      move: () => {
        actual = { ...actual, frame: { ...frame, x: 1850 } };
        scale = 1.25;
      },
      replace: () => {
        replacement = true;
      },
      rebuild: () => {
        control += "-rebuilt";
      },
      changeText: (text: string) => {
        treeText = text;
      },
      setTruncated: (value: boolean) => {
        truncated = value;
      },
      setSnapshotWindow: (window: NativeWindowChoice) => {
        snapshotWindow = window;
      },
      setFocus: (value: boolean) => {
        focus = value;
      },
      setOverlay: (value: boolean) => {
        overlay = value;
      },
      setPhysicalDelivery: (delivery: RuntimeAction["delivery"]) => {
        physicalDelivery = delivery;
      },
      hold: (wait: (signal: AbortSignal) => Promise<void>) => {
        pause = wait;
      },
      holdSnapshot: (wait: (signal: AbortSignal) => Promise<void>) => {
        pauseSnapshot = wait;
      },
      loseActionReply: (code = "accessibility_error") => {
        lostActionReply = code;
      },
      refuse: (code?: string) => {
        refusal = code;
      },
    };
  });
}

const click = {
  op: "click",
  target: { kind: "element", index: 2 },
  clickCount: 1,
  button: "left",
  foreground: false,
  maxNodes: 400,
} as const;
const snapshot = { op: "snapshot", maxNodes: 400 } as const;

it.effect("distinguishes missing and ambiguous focus from a control on another page", () =>
  Effect.gen(function* () {
    for (const focus of ["missing", "ambiguous"] as const) {
      const { windows, attachB, packets, sends } = yield* setup("macos", focus);
      const app = yield* attachB;
      const observed = yield* windows.run({ ...snapshot, app }, first);
      const before = packets.length;
      const refused = yield* windows
        .run({ op: "type", app, text: "draft", maxNodes: 400 }, first, observed.snapshot?.id)
        .pipe(Effect.flip);
      expect(refused.code).toBe("stale_observation");
      expect(refused.message).toContain(focus === "missing" ? "No focused control" : "no unique");
      expect(refused.message).toContain("fresh computer_snapshot");
      expect(refused.message).not.toContain("startElementIndex");
      expect(packets).toHaveLength(before);
      expect(sends).toHaveLength(0);
    }
  }),
);

it.effect("keeps Stop effective even when no provider read the grant before release", () =>
  Effect.gen(function* () {
    const { windows, attach } = yield* setup("macos");
    yield* attach();
    yield* windows.control({ op: "revoke", threadId: first });
    expect(windows.windowAccess(first)).toBe("released");
    expect(windows.windowAccess(second)).toBeUndefined();
    yield* windows.revokeAll();
    expect(windows.windowAccess(first)).toBe("released");
    const newTask = Symbol();
    expect(windows.windowAccess(first, { newTask, phase: "begin" })).toBeUndefined();
    expect(windows.windowAccess(first, { newTask, phase: "check" })).toBeUndefined();
    expect(windows.windowAccess(first)).toBe("released");
    expect(windows.windowAccess(first, { newTask: Symbol(), phase: "activate" })).toBe("released");
    expect(windows.windowAccess(first, { newTask, phase: "activate" })).toBeUndefined();
    expect(windows.windowAccess(first)).toBeUndefined();
    yield* attach();
    expect(windows.windowAccess(first, { newTask, phase: "begin" })).toBe("tabs");
    yield* windows.control({ op: "take", threadId: first });
    expect(windows.windowAccess(first, { newTask, phase: "begin" })).toBe("paused");
    yield* windows.revokeAll();
    expect(windows.windowAccess(first)).toBe("released");
    yield* windows.revokeThread(first);
    expect(windows.windowAccess(first)).toBeUndefined();
  }),
);

it.effect("rejects an incomplete physical approval before touching an existing grant", () =>
  Effect.gen(function* () {
    const f = yield* setup("x11");
    const { grant } = yield* f.attach(first, windowA.id, false);
    const { foregroundReviewId } = yield* f.windows.control({ op: "list", threadId: first });
    yield* f.windows.revokeAll("physical");
    const current = yield* f.windows.control({ op: "list", threadId: first });
    expect(current.foregroundReviewId).not.toBe(foregroundReviewId);
    const replaces = { selector: grant!.selector };
    const reviewedWindow = windowB;
    const review = { foregroundReviewId: current.foregroundReviewId! };
    const before = f.packets.length;
    for (const incomplete of [
      { replaces, reviewedWindow },
      { ...review, replaces },
      { ...review, reviewedWindow },
    ]) {
      const result = yield* f.windows
        .control({
          op: "attach",
          threadId: first,
          windowId: windowB.id,
          foreground: true,
          ...incomplete,
        })
        .pipe(Effect.result);
      expect(result._tag).toBe("Failure");
      expect(f.windows.get(first)).toEqual(grant);
      expect(f.packets).toHaveLength(before);
    }
  }),
);

it.effect("rejects a delayed physical approval reviewed before Stop, even on an empty thread", () =>
  Effect.gen(function* () {
    const f = yield* setup("x11");
    const list = f.windows.control({ op: "list", threadId: first });
    const before = yield* list;
    expect(before.foregroundReviewId).toBeTypeOf("string");
    const attach = (foregroundReviewId: string) =>
      f.windows.control({
        op: "attach",
        threadId: first,
        reviewedWindow: windowB,
        windowId: windowB.id,
        foreground: true,
        replaces: null,
        foregroundReviewId,
      });
    expect(yield* f.windows.revokeAll("physical")).toBe(false);
    expect((yield* attach(before.foregroundReviewId!).pipe(Effect.flip)).code).toBe("window_stale");
    expect(f.windows.get(first)).toBeUndefined();
    const after = yield* list;
    expect(after.foregroundReviewId).not.toBe(before.foregroundReviewId);
    const approved = yield* attach(after.foregroundReviewId!);
    expect(approved.grant?.foreground).toBe(true);
    expect(approved.foregroundReviewId).toBeUndefined();
    expect(yield* f.windows.revokeAll("physical")).toBe(true);
    expect(yield* f.windows.revokeAll("physical")).toBe(false);
  }),
);

it("cancels current and queued physical input without a mounted composer or a free gate", async () => {
  const f = await Effect.runPromise(setup("windows"));
  const app = await Effect.runPromise(f.attachB);
  const sibling = await Effect.runPromise(
    f.windows.control({
      op: "attachReadOnly",
      threadId: second,
      reviewedWindow: windowA,
    }),
  );
  const initial = await Effect.runPromise(f.windows.run({ ...snapshot, app }, first));
  const action = f.windows
    .run({ ...click, foreground: true, app }, first, initial.snapshot?.id)
    .pipe(Effect.flip);
  const started = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  f.hold((signal) => {
    started.resolve(signal);
    return release.promise;
  });
  const pending = Effect.runPromise(action);
  const signal = await started.promise;
  const queued = Effect.runPromise(action);
  try {
    Effect.runSync(f.windows.revokeAll("physical"));
    expect(signal.aborted).toBe(true);
    expect(f.windows.windowAccess(first)).toBe("released");
    expect(f.windows.get(second)).toEqual(sibling.grant);
    release.resolve();
    expect((await pending).code).toBe("user_turn");
    expect(["user_turn", "window_grant_required"]).toContain((await queued).code);
    expect(f.sends).toHaveLength(0);
  } finally {
    release.resolve();
    await Promise.allSettled([pending, queued]);
  }
});

it.each([true, false])(
  "checks a pending approval during the desktop shortcut (physical=%s)",
  async (foreground) => {
    const f = await Effect.runPromise(setup("macos"));
    const existing = await Effect.runPromise(f.attach(first, windowA.id, false));
    const approval = await Effect.runPromise(f.review(first, windowB));
    const waiting = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const pending = Effect.runPromise(
      f.windows
        .control(
          {
            op: "attach",
            threadId: first,
            windowId: windowB.id,
            foreground,
            ...approval,
          },
          Effect.promise(() => {
            waiting.resolve();
            return release.promise;
          }),
        )
        .pipe(Effect.result),
    );
    await waiting.promise;
    Effect.runSync(f.windows.revokeAll("physical"));
    release.resolve();
    const result = await pending;
    if (foreground) {
      expect(result).toMatchObject({ _tag: "Failure", failure: { code: "user_turn" } });
      expect(f.windows.get(first)).toEqual(existing.grant);
    } else {
      expect(result).toMatchObject({ _tag: "Success", success: { grant: { window: windowB } } });
    }
  },
);

it.effect("never allows a late controller probe to clear a newer Stop", () =>
  Effect.gen(function* () {
    const { windows, attach } = yield* setup("macos");
    const stop = windows.control({ op: "revoke", threadId: first });
    yield* attach();
    yield* stop;
    for (const change of ["replace", "disable", "supersede", "stop"]) {
      const newTask = Symbol();
      expect(windows.windowAccess(first, { newTask, phase: "begin" })).toBeUndefined();
      if (change === "replace") {
        yield* attach();
        yield* stop;
      } else if (change === "disable") yield* windows.revokeAll();
      else if (change === "stop") yield* stop;
      else windows.windowAccess(first, { newTask: Symbol(), phase: "begin" });
      expect(windows.windowAccess(first, { newTask, phase: "check" })).toBe("released");
      expect(windows.windowAccess(first, { newTask, phase: "activate" })).toBe("released");
      expect(windows.windowAccess(first)).toBe("released");
    }
  }),
);

for (const change of ["disable", "stop", "archive", "supersede"] as const) {
  it.each(["attach", "attachReadOnly", "reviewSelection"] as const)(
    `invalidates a pending %s during asynchronous authorization on ${change}`,
    async (op) => {
      const { windows, packets, attach, review } = await Effect.runPromise(setup("macos"));
      const approval = await Effect.runPromise(review(first, windowA));
      const before = packets.length;
      const checking = Promise.withResolvers<void>();
      const checked = Promise.withResolvers<void>();
      const pending = Effect.runPromise(
        windows
          .control(
            op === "attach"
              ? { op, threadId: first, windowId: windowA.id, foreground: true, ...approval }
              : { op, threadId: first, reviewedWindow: windowA },
            Effect.promise(() => {
              checking.resolve();
              return checked.promise;
            }),
          )
          .pipe(Effect.flip),
      );
      await checking.promise;
      try {
        expect(windows.windowAccess(first)).toBe("paused");
        if (change === "disable") await Effect.runPromise(windows.revokeAll());
        if (change === "stop")
          await Effect.runPromise(windows.control({ op: "revoke", threadId: first }));
        if (change === "archive") await Effect.runPromise(windows.revokeThread(first));
        if (change === "supersede") await Effect.runPromise(attach());
        checked.resolve();
        expect((await pending).code).toBe("user_turn");
        expect(windows.get(first)?.window.id).toBe(change === "supersede" ? windowB.id : undefined);
        expect(packets).toHaveLength(before + (change === "supersede" ? 2 : 0));
      } finally {
        checked.resolve();
        await Promise.allSettled([pending]);
      }
    },
  );
}

it("withdraws a one-time review during discovery before reading any selected text", async () => {
  const f = await Effect.runPromise(setup("x11"));
  const started = Promise.withResolvers<AbortSignal>();
  const allow = Promise.withResolvers<void>();
  f.holdSnapshot((signal) => {
    started.resolve(signal);
    return allow.promise;
  });
  const request = Effect.runPromise(
    f.windows
      .control({
        op: "reviewSelection",
        threadId: first,
        reviewedWindow: windowB,
      })
      .pipe(Effect.flip),
  );
  try {
    const signal = await started.promise;
    await Effect.runPromise(f.windows.revokeAll());
    expect(signal.aborted).toBe(true);
    allow.resolve();
    expect((await request).code).toBe("user_turn");
    expect(f.packets.map(({ op }) => op)).toEqual(["listWindows", "snapshot"]);
    expect(f.windows.get(first)).toBeUndefined();
  } finally {
    allow.resolve();
    await request;
  }
});

it.effect(
  "requires a reviewed window for inspection and revokes control when permissions narrow",
  () =>
    Effect.gen(function* () {
      const { windows, attach, packets, sends } = yield* setup("macos");
      const original = (yield* attach()).grant!;
      const oldApp = { kind: "attachment" as const, selector: original.selector };
      const oldRead = yield* windows.run({ ...snapshot, app: oldApp }, first);
      const inspect = (reviewedWindow: NativeWindowChoice) =>
        windows.control({ op: "attachReadOnly", threadId: first, reviewedWindow });
      expect((yield* inspect({ ...windowB, title: "Changed" }).pipe(Effect.flip)).code).toBe(
        "window_stale",
      );
      expect(windows.get(first)).toEqual(original);
      const grant = (yield* inspect(windowB)).grant!;
      expect(grant).toMatchObject({
        readOnly: true,
        foreground: false,
        mode: "agent",
        window: windowB,
      });
      expect(grant.selector).not.toBe(original.selector);
      expect(windows.windowAccess(first, { newTask: Symbol(), phase: "begin" })).toBe("tabs");
      const app = { kind: "attachment" as const, selector: grant.selector };
      const id = (yield* windows.run({ ...snapshot, app }, first)).snapshot!.id;
      const count = packets.length;
      expect(
        (yield* windows
          .run({ ...click, app: oldApp }, first, oldRead.snapshot?.id)
          .pipe(Effect.flip)).code,
      ).toBe("window_grant_required");
      for (const request of [
        { ...click, app },
        { ...click, app, foreground: true },
        { op: "focusApp", app },
        { op: "screenshot", app, path: "unmanaged.png" },
      ] as const) {
        expect((yield* windows.run(request, first, id).pipe(Effect.flip)).code).toBe("read_only");
      }
      expect((yield* windows.capture(app, first, id, { save: true }).pipe(Effect.flip)).code).toBe(
        "read_only",
      );
      expect(packets).toHaveLength(count);
      expect((yield* windows.cached(app, first, id)).id).toBe(id);
      expect((yield* attach(second, windowB.id).pipe(Effect.flip)).code).toBe("window_busy");
      // A read-only window leaves the desktop pointer available to another grant.
      expect((yield* attach(second, windowA.id)).grant?.foreground).toBe(true);
      const edit = (yield* attach(first, windowB.id, false)).grant!;
      expect(edit.selector).not.toBe(grant.selector);
      expect(edit.readOnly).toBeUndefined();
      expect((yield* windows.run({ ...click, app }, first, id).pipe(Effect.flip)).code).toBe(
        "window_grant_required",
      );
      expect(sends).toHaveLength(0);
    }),
);

it.effect("clears a failed approval and keeps Stop available without another settings check", () =>
  Effect.gen(function* () {
    const { windows, packets, attach } = yield* setup("macos");
    const denial = new ComputerUseError({ code: "disabled", message: "Disabled" });
    const check = Effect.fail(denial);
    expect(
      yield* windows
        .control({ op: "attach", threadId: first, windowId: windowA.id, foreground: false }, check)
        .pipe(Effect.flip),
    ).toBe(denial);
    expect(windows.windowAccess(first)).toBeUndefined();
    expect(yield* windows.control({ op: "list", threadId: first }, check).pipe(Effect.flip)).toBe(
      denial,
    );
    expect(packets).toHaveLength(0);
    const { grant } = yield* attach();
    expect(
      yield* windows
        .control({ op: "reveal", threadId: first, selector: grant!.selector }, check)
        .pipe(Effect.flip),
    ).toBe(denial);
    expect(yield* windows.control({ op: "revoke", threadId: first }, check)).toEqual({
      grant: null,
    });
    expect(windows.windowAccess(first)).toBe("released");
  }),
);

for (const op of ["attach", "attachReadOnly"] as const) {
  it.effect(
    `checks the grant shown by the picker before ${op}, even if a peer notification is late`,
    () =>
      Effect.gen(function* () {
        const { windows, attach, packets } = yield* setup("macos");
        const approve = (replaces: null | { selector: string; takeoverId?: string }) =>
          windows.control({
            op,
            threadId: first,
            replaces,
            reviewedWindow: windowA,
            windowId: windowA.id,
            foreground: false,
          });
        const original = (yield* attach()).grant!;
        const initial = { selector: original.selector };
        const unchanged = packets.length;
        expect((yield* approve(null).pipe(Effect.flip)).code).toBe("window_stale");
        expect(windows.get(first)).toEqual(original);
        expect(packets).toHaveLength(unchanged);
        const taken = (yield* windows.control({ op: "take", threadId: first, ...initial })).grant!;
        const returned = (yield* windows.control({
          op: "resume",
          threadId: first,
          ...initial,
          takeoverId: taken.takeoverId!,
        })).grant!;
        expect((yield* approve(initial).pipe(Effect.flip)).code).toBe("window_stale");
        expect(windows.get(first)).toEqual(returned);
        const replacement = (yield* approve({ ...initial, takeoverId: taken.takeoverId! })).grant!;
        expect(replacement.window).toEqual(windowA);
        expect((yield* approve(initial).pipe(Effect.flip)).code).toBe("window_stale");
        expect(windows.get(first)).toEqual(replacement);
        yield* windows.control({ op: "revoke", threadId: first, selector: replacement.selector });
        expect((yield* approve({ selector: replacement.selector }).pipe(Effect.flip)).code).toBe(
          "window_stale",
        );
        expect(windows.windowAccess(first)).toBe("released");
        expect((yield* approve(null)).grant?.window).toEqual(windowA);
      }),
  );
}

it.effect("refuses a changed window before granting control and keeps the previous selection", () =>
  Effect.gen(function* () {
    const f = yield* setup("windows");
    const previous = yield* f.attach(first, windowA.id, false);
    const approval = yield* f.review(first, windowB);
    const attach = (reviewedWindow: NativeWindowChoice) =>
      f.windows.control({
        op: "attach",
        threadId: first,
        windowId: windowB.id,
        foreground: true,
        ...approval,
        reviewedWindow,
      });
    for (const choice of [
      windowA,
      { ...windowB, title: "New document" },
      { ...windowB, pid: windowB.pid + 1 },
      { ...windowB, app: "Other app" },
      { ...windowB, frame: { ...windowB.frame, x: 100 } },
    ]) {
      expect((yield* Effect.flip(attach(choice))).code).toBe("window_stale");
      expect(f.windows.get(first)).toEqual(previous.grant);
    }
    expect((yield* attach(windowB)).grant?.window).toEqual(windowB);
  }),
);

it.effect("reports only the current exact attachment's runtime activity", () =>
  Effect.gen(function* () {
    const f = yield* setup("windows");
    const attached = yield* f.attach();
    expect(attached.grant?.foreground).toBe(true);
    expect(attached.capabilities?.session).toBe("windows");
    expect(attached).not.toHaveProperty("activity");
    const app = { kind: "attachment", selector: attached.grant!.selector } as const;
    const status = f.windows.control({ op: "status", threadId: first });
    const observe = f.windows.run({ ...snapshot, app }, first);
    const physical = (id: string | undefined) =>
      f.windows.run({ ...click, foreground: true, app }, first, id);

    const initial = yield* observe;
    expect(yield* status).toEqual({
      grant: attached.grant,
      capabilities: attached.capabilities,
      activity: "background",
      lastAction: { operation: "snapshot", state: "observed" },
    });
    f.setFocus(false);
    expect((yield* physical(initial.snapshot?.id).pipe(Effect.flip)).code).toBe("focus_changed");
    expect(yield* status).toEqual({
      grant: attached.grant,
      capabilities: attached.capabilities,
      activity: "needs_foreground",
      lastAction: { operation: "click", state: "failed" },
    });

    const fresh = yield* observe;
    yield* f.windows.run({ op: "screenshot", app, path: "fixture.png" }, first, fresh.snapshot?.id);
    const packetCount = f.packets.length;
    expect((yield* f.windows.run({ ...snapshot, app }, second).pipe(Effect.flip)).code).toBe(
      "window_grant_required",
    );
    expect(
      (yield* f.windows
        .run({ ...snapshot, app: { ...app, selector: "window:stale" } }, first)
        .pipe(Effect.flip)).code,
    ).toBe("window_grant_required");
    expect(yield* f.windows.control({ op: "status", threadId: second })).toEqual({ grant: null });
    expect((yield* status).activity).toBe("needs_foreground");
    expect(f.packets).toHaveLength(packetCount);

    f.setFocus(true);
    f.setPhysicalDelivery("background");
    const background = yield* physical(fresh.snapshot?.id);
    expect((yield* status).activity).toBe("background");
    expect((yield* status).lastAction).toEqual({ operation: "click", state: "unchanged" });
    f.setPhysicalDelivery("foreground");
    const foreground = yield* physical(background.snapshot?.id);
    expect((yield* status).activity).toBe("foreground");
    f.setPhysicalDelivery(undefined);
    const unknown = yield* physical(foreground.snapshot?.id);
    expect(yield* status).not.toHaveProperty("activity");

    f.setFocus(false);
    expect((yield* physical(unknown.snapshot?.id).pipe(Effect.flip)).code).toBe("focus_changed");
    const next = yield* observe;
    yield* f.windows.run({ ...click, app }, first, next.snapshot?.id);
    expect((yield* status).activity).toBe("background");
    const replacement = yield* f.attach(first, windowA.id);
    expect(replacement.grant?.selector).not.toBe(app.selector);
    expect(replacement).not.toHaveProperty("activity");
    expect(replacement).not.toHaveProperty("lastAction");
  }),
);

it("ignores a late focus failure after takeover and return of the same attachment", async () => {
  const f = await Effect.runPromise(setup("windows"));
  const app = await Effect.runPromise(f.attachB);
  const initial = await Effect.runPromise(f.windows.run({ ...snapshot, app }, first));
  const started = Promise.withResolvers<AbortSignal>();
  const release = Promise.withResolvers<void>();
  f.hold((signal) => {
    started.resolve(signal);
    return release.promise;
  });
  const pending = Effect.runPromise(
    f.windows
      .run({ ...click, foreground: true, app }, first, initial.snapshot?.id)
      .pipe(Effect.flip),
  );
  const signal = await started.promise;
  const status = f.windows.control({ op: "status", threadId: first });
  try {
    expect((await Effect.runPromise(status)).activity).toBe("checking_foreground");
    expect((await Effect.runPromise(status)).lastAction).toEqual({
      operation: "click",
      state: "running",
    });
    const aborted = Promise.withResolvers<void>();
    signal.addEventListener("abort", () => aborted.resolve(), { once: true });
    const take = Effect.runPromise(f.windows.control({ op: "take", threadId: first }));
    await aborted.promise;
    expect(await Effect.runPromise(status)).not.toHaveProperty("activity");
    const paused = await Effect.runPromise(status);
    expect(paused.grant?.mode).toBe("user");
    const returning = Effect.runPromise(
      f.windows.control({
        op: "resume",
        threadId: first,
        selector: app.selector,
        takeoverId: paused.grant!.takeoverId!,
      }),
    );
    // Even a valid return must wait for the old input packet to drain.
    expect((await Effect.runPromise(status)).grant?.mode).toBe("user");
    f.setFocus(false);
    release.resolve();
    expect((await pending).code).toBe("user_turn");
    expect((await take).grant?.mode).toBe("user");
    const resume = await returning;
    expect(resume.grant).toMatchObject({ selector: app.selector, mode: "agent" });
    expect(await Effect.runPromise(status)).toEqual({
      grant: resume.grant,
      capabilities: resume.capabilities,
    });
  } finally {
    release.resolve();
    await Promise.allSettled([pending]);
  }
});

for (const desktop of ["windows", "macos", "x11", "wayland"] as const) {
  it.effect(
    `pins ${desktop} to the selected duplicate-title window and invalidates moved layouts and rebuilt controls`,
    () =>
      Effect.gen(function* () {
        const f = yield* setup(desktop);
        const app = yield* f.attachB;
        const initial = yield* f.windows.run({ ...snapshot, app }, first);
        expect(initial.snapshot?.window.key).toBe(windowB.id);
        expect((yield* f.windows.run({ ...snapshot, app }, second).pipe(Effect.flip)).code).toBe(
          "window_grant_required",
        );
        expect((yield* f.attach(second, windowB.id, false).pipe(Effect.flip)).code).toBe(
          "window_busy",
        );
        f.move();
        expect(
          (yield* f.windows.run({ ...click, app }, first, initial.snapshot?.id).pipe(Effect.flip))
            .code,
        ).toBe("stale_observation");
        const moved = yield* f.windows.run({ ...snapshot, app }, first);
        f.rebuild();
        expect(
          (yield* f.windows.run({ ...click, app }, first, moved.snapshot?.id).pipe(Effect.flip))
            .code,
        ).toBe("stale_observation");
        const rebuilt = yield* f.windows.run({ ...snapshot, app }, first);
        expect(rebuilt.snapshot?.id).not.toBe(moved.snapshot?.id);
        expect(
          (yield* f.windows.run({ ...click, app }, first, moved.snapshot?.id).pipe(Effect.flip))
            .code,
        ).toBe("stale_observation");
        yield* f.windows.run({ ...click, app }, first, rebuilt.snapshot?.id);
        expect(f.sends).toHaveLength(1);
        expect(f.sends[0]).toMatchObject({
          app: { kind: "window", id: windowB.id },
          native: { scale: 1.25, title: windowB.title },
        });
        f.replace();
        expect((yield* f.windows.run({ ...snapshot, app }, first).pipe(Effect.flip)).code).toBe(
          "window_stale",
        );
      }),
  );
}

for (const desktop of ["windows", "macos", "x11"] as const) {
  it.effect(
    `protects the ${desktop} pointer when the user switches focus or an overlay appears`,
    () =>
      Effect.gen(function* () {
        const f = yield* setup(desktop);
        const app = yield* f.attachB;
        expect((yield* f.attach(second, windowA.id).pipe(Effect.flip)).code).toBe("pointer_busy");
        const initial = yield* f.windows.run({ ...snapshot, app }, first);
        const point = {
          ...click,
          app,
          foreground: true,
          target: { kind: "point", x: 12, y: 9 },
        } as const;
        f.setOverlay(true);
        expect(
          (yield* f.windows.run(point, first, initial.snapshot?.id).pipe(Effect.flip)).code,
        ).toBe("target_occluded");
        expect(yield* f.windows.control({ op: "status", threadId: first })).not.toHaveProperty(
          "activity",
        );
        const afterOverlay = f.packets.length;
        expect(
          (yield* f.windows.run(point, first, initial.snapshot?.id).pipe(Effect.flip)).code,
        ).toBe("stale_observation");
        expect(f.packets).toHaveLength(afterOverlay);
        f.setOverlay(false);
        f.setFocus(false);
        const fresh = yield* f.windows.run({ ...snapshot, app }, first);
        expect(
          (yield* f.windows.run(point, first, fresh.snapshot?.id).pipe(Effect.flip)).code,
        ).toBe("focus_changed");
        expect(f.sends).toHaveLength(0);
      }),
  );
}

it.effect("shows only recognized refusal reasons and clears them after a fresh read", () =>
  Effect.gen(function* () {
    const f = yield* setup("x11");
    const app = yield* f.attachB;
    const status = f.windows.control({ op: "status", threadId: first });
    for (const code of [
      "target_occluded",
      "input_busy",
      "focus_unconfirmed",
      "sensitive_field",
      "private-data",
    ]) {
      const initial = yield* f.windows.run({ ...snapshot, app }, first);
      expect((yield* status).lastAction).toEqual({ operation: "snapshot", state: "observed" });
      f.refuse(code);
      const failed = yield* f.windows
        .run({ ...click, app, foreground: true }, first, initial.snapshot?.id)
        .pipe(Effect.flip);
      expect(failed.code).toBe(code);
      expect((yield* status).activity).toBeUndefined();
      expect((yield* status).lastAction).toEqual({
        operation: "click",
        state: "failed",
        ...(code === "private-data" ? {} : { reason: code }),
      });
      f.refuse();
    }
    const initial = yield* f.windows.run({ ...snapshot, app }, first);
    f.refuse("sensitive_field");
    yield* f.windows.capture(app, first, initial.snapshot?.id, {}).pipe(Effect.flip);
    expect((yield* status).lastAction).toEqual({
      operation: "screenshot",
      state: "failed",
      reason: "sensitive_field",
    });
    f.refuse("window_stale");
    yield* f.windows.waitForCondition(app, first, { text: "Ready" }, 1000).pipe(Effect.flip);
    expect((yield* status).lastAction).toEqual({
      operation: "snapshot",
      state: "failed",
      reason: "window_stale",
    });
    expect(f.sends).toHaveLength(0);
  }),
);

it.effect("distinguishes interrupted gestures from refusals before dispatch", () =>
  Effect.gen(function* () {
    const f = yield* setup("x11");
    const app = yield* f.attachB;
    const initial = yield* f.windows.run({ ...snapshot, app }, first);
    f.loseActionReply("input_unverified");
    const request = { ...click, app, clickCount: 2, foreground: true } as const;
    const action = f.windows.run(request, first, initial.snapshot?.id).pipe(Effect.flip);
    const error = yield* action;
    expect(error.code).toBe("input_unverified");
    expect(error.message).toContain("Do not repeat");
    expect((yield* f.windows.control({ op: "status", threadId: first })).lastAction).toEqual({
      operation: "click",
      state: "unverified",
    });
    expect((yield* action).code).toBe("stale_observation");
    expect(f.sends).toHaveLength(1);
  }),
);

it.effect("requires a fresh snapshot when native input lands but its reply is lost", () =>
  Effect.gen(function* () {
    const f = yield* setup("macos");
    const app = yield* f.attachB;
    const initial = yield* f.windows.run({ ...snapshot, app }, first);
    const action = f.windows.run({ ...click, app }, first, initial.snapshot?.id).pipe(Effect.flip);
    f.loseActionReply();
    const error = yield* action;
    expect(error.code).toBe("accessibility_error");
    expect(error.message).toContain("Do not repeat");
    const current = yield* f.windows.control({ op: "status", threadId: first });
    expect(current).not.toHaveProperty("activity");
    expect(current.lastAction).toEqual({ operation: "click", state: "unverified" });
    expect((yield* action).code).toBe("stale_observation");
    expect(f.sends).toHaveLength(1);
    const fresh = yield* f.windows.run({ ...snapshot, app }, first);
    expect(fresh.snapshot?.id).not.toBe(initial.snapshot?.id);
    expect(fresh.snapshot?.treeText).toContain('Button "Sent"');
    expect(f.sends).toHaveLength(1);
  }),
);

it.effect(
  "gives Wayland semantic access with DISPLAY present while refusing a foreground grant",
  () =>
    Effect.gen(function* () {
      const f = yield* setup("wayland");
      expect((yield* f.attach(first, windowB.id, true).pipe(Effect.flip)).code).toBe(
        "background_unavailable",
      );
      const app = yield* f.attachB;
      const initial = yield* f.windows.run({ ...snapshot, app }, first);
      expect(
        (yield* f.windows
          .run({ ...click, app, foreground: true }, first, initial.snapshot?.id)
          .pipe(Effect.flip)).code,
      ).toBe("foreground_denied");
      yield* f.windows.run({ ...click, app }, first, initial.snapshot?.id);
      expect(f.sends).toHaveLength(1);
    }),
);

it("cancels an in-flight packet and discards queued input across takeover and resume", async () => {
  const f = await Effect.runPromise(setup("windows"));
  const app = await Effect.runPromise(f.attachB);
  for (const op of ["take", "revoke"] as const) {
    const stale = await Effect.runPromise(
      Effect.flip(
        f.windows.control({
          op,
          threadId: first,
          selector: "window:replaced",
        }),
      ),
    );
    expect(stale.code).toBe("window_stale");
  }
  expect(f.windows.get(first)).toMatchObject({ mode: "agent", selector: app.selector });
  const initial = await Effect.runPromise(f.windows.run({ ...snapshot, app }, first));
  const action = f.windows.run({ ...click, app }, first, initial.snapshot?.id).pipe(Effect.flip);
  const started = Promise.withResolvers<void>();
  f.hold(
    (signal) =>
      new Promise<void>((resolve) => {
        started.resolve();
        signal.addEventListener("abort", () => resolve(), { once: true });
      }),
  );
  const current = Effect.runPromise(action);
  await started.promise;
  const queued = Effect.runPromise(action);
  const taken = await Effect.runPromise(f.windows.control({ op: "take", threadId: first }));
  expect(await current).toMatchObject({
    code: "user_turn",
    message: expect.stringContaining("Do not repeat"),
  });
  expect(await queued).toMatchObject({
    code: "user_turn",
    message: expect.not.stringContaining("Do not repeat"),
  });
  const pausedRead = await Effect.runPromise(
    f.windows.run({ ...snapshot, app }, first).pipe(Effect.flip),
  );
  expect(pausedRead.message).not.toContain("Input may");
  expect(f.sends).toHaveLength(0);
  f.rebuild();
  const resume = {
    op: "resume",
    threadId: first,
    takeoverId: taken.grant!.takeoverId!,
    meaning: "  Export the selected rows  ",
  } as const;
  const staleResume = await Effect.runPromise(
    Effect.flip(f.windows.control({ ...resume, selector: "window:replaced" })),
  );
  expect(staleResume.code).toBe("window_stale");
  await Effect.runPromise(f.windows.control({ ...resume, selector: app.selector }));
  expect((await Effect.runPromise(action)).code).toBe("stale_observation");
  const after = await Effect.runPromise(
    f.windows.run({ ...snapshot, app }, first, undefined, true),
  );
  expect(after.handoff).toContain("layout changed");
  expect(after.userDemonstration).toBe("Export the selected rows");
  expect(after.snapshot?.id).not.toBe(initial.snapshot?.id);
  const next = await Effect.runPromise(f.windows.run({ ...snapshot, app }, first, undefined, true));
  expect(next.userDemonstration).toBe("Export the selected rows");
  const revoked = await Effect.runPromise(f.windows.control({ op: "revoke", threadId: first }));
  expect(revoked).toEqual({ grant: null });
  expect((await Effect.runPromise(action)).code).toBe("window_grant_required");
});

it.effect("verifies changed window text privately and still requires a fresh agent snapshot", () =>
  Effect.gen(function* () {
    const f = yield* setup("windows");
    const app = yield* f.attachB;
    const initial = yield* f.windows.run({ ...snapshot, maxNodes: 72, app }, first);
    f.changeText('1 Window\n\t2 Button "Send selected rows"');
    const { grant } = yield* f.windows.control({ op: "take", threadId: first });
    expect(f.packets.at(-1)).toEqual({
      op: "snapshot",
      app: { kind: "window", id: windowB.id },
      maxNodes: 72,
      native: { foreground: false },
    });
    expect(grant?.takeoverId).toBeTruthy();
    const resume = {
      op: "resume",
      threadId: first,
      selector: app.selector,
      takeoverId: grant!.takeoverId!,
    } as const;
    f.changeText('1 Window\n\t2 Button "Export selected rows"');
    const result = yield* f.windows.control(resume);
    expect(result).toEqual({
      grant: { ...grant, mode: "agent" },
      capabilities: expect.objectContaining({ session: "windows" }),
      continuationId: expect.any(String),
    });
    expect(f.packets.at(-1)).toEqual({
      op: "snapshot",
      app: { kind: "window", id: windowB.id },
      maxNodes: 72,
      native: { foreground: false },
    });
    expect(f.sends).toHaveLength(0);
    expect(yield* f.windows.control({ op: "status", threadId: first })).toEqual({
      grant: result.grant,
      capabilities: result.capabilities,
    });
    const packetCount = f.packets.length;
    const receipt = { selector: resume.selector, takeoverId: resume.takeoverId };
    const recover = (returnFor = receipt) =>
      f.windows.control({ op: "status", threadId: first, returnFor });
    expect(yield* recover()).toEqual(result);
    expect((yield* recover({ ...receipt, takeoverId: "older" })).continuationId).toBeUndefined();
    expect(
      (yield* recover({ ...receipt, selector: "window:other" })).continuationId,
    ).toBeUndefined();
    expect(yield* f.windows.control(resume)).toEqual(result);
    expect(f.packets).toHaveLength(packetCount);
    expect(
      (yield* Effect.flip(f.windows.run({ ...click, app }, first, initial.snapshot?.id))).code,
    ).toBe("stale_observation");
    const after = yield* f.windows.run({ ...snapshot, app }, first, undefined, true);
    expect((yield* recover()).continuationId).toBeUndefined();
    expect((yield* f.windows.control(resume)).continuationId).toBeUndefined();
    expect(after.handoff).toContain("observable window state changed");
    expect(after.handoff).toContain("New or changed current controls include 2.");
    expect(after.handoff).not.toContain("Send selected rows");
    const continuation = yield* f.windows.run({ ...snapshot, app }, first, undefined, true);
    expect(continuation.handoff).toBe(after.handoff);
    f.changeText('1 Window\n\t2 Button "Export finished"');
    const later = yield* f.windows.run({ ...snapshot, app }, first, undefined, true);
    expect(later.handoff).toContain("The window changed again after control returned.");
    expect(later.handoff).not.toContain("New or changed current controls");
    yield* f.windows.run({ ...click, app }, first, later.snapshot?.id);
    expect(f.sends).toHaveLength(1);
  }),
);

it.effect("issues a receipt only for an observed change or explicitly supplied meaning", () =>
  Effect.gen(function* () {
    const f = yield* setup("x11");
    const app = yield* f.attachB;
    const take = f.windows.control({ op: "take", threadId: first });
    const resume = (takeoverId: string, meaning?: string) =>
      f.windows.control({
        op: "resume",
        threadId: first,
        selector: app.selector,
        takeoverId,
        ...(meaning ? { meaning } : {}),
      });

    const noBaseline = yield* take;
    expect((yield* resume(noBaseline.grant!.takeoverId!)).continuationId).toBeUndefined();
    yield* f.windows.run({ ...snapshot, app }, first);
    f.changeText('1 Window\n\t2 Button "Changed before takeover"');
    const unchanged = yield* take;
    const returned = yield* resume(unchanged.grant!.takeoverId!, "   ");
    expect(returned.continuationId).toBeUndefined();
    expect(returned.incompleteView).toBeUndefined();
    yield* f.windows.run({ ...snapshot, app }, first);
    const changed = yield* take;
    f.rebuild();
    expect((yield* resume(changed.grant!.takeoverId!)).continuationId).toBeTruthy();

    // A second takeover before the agent observes the result begins a new handoff.
    const explained = yield* take;
    const meaning = "Export the selected rows";
    const result = yield* resume(explained.grant!.takeoverId!, `  ${meaning}  `);
    expect(result).toEqual({
      grant: { ...explained.grant, mode: "agent" },
      capabilities: explained.capabilities,
      continuationId: expect.any(String),
    });
    const after = yield* f.windows.run({ ...snapshot, app }, first, undefined, true);
    expect(after.userDemonstration).toBe(meaning);
  }),
);

it.effect(
  "does not invent a handoff correction when controls disappear from an incomplete read",
  () =>
    Effect.gen(function* () {
      const f = yield* setup("macos");
      const app = yield* f.attachB;
      for (const partial of ["take", "resume", "explained"]) {
        f.setTruncated(partial === "take");
        f.changeText('1 Window\n\t2 Button "Export"');
        const { grant, incompleteView } = yield* f.windows.control({ op: "take", threadId: first });
        expect(Boolean(incompleteView)).toBe(partial === "take");
        f.setTruncated(partial !== "take");
        f.changeText("1 Window");
        const meaning = partial === "explained" ? "I changed the selection." : undefined;
        const returned = yield* f.windows.control({
          op: "resume",
          threadId: first,
          selector: app.selector,
          takeoverId: grant!.takeoverId!,
          ...(meaning ? { meaning } : {}),
        });
        expect(returned.grant?.mode).toBe("agent");
        expect(Boolean(returned.continuationId)).toBe(Boolean(meaning));
        expect(Boolean(returned.incompleteView)).toBe(!meaning);
        f.setTruncated(false);
        f.changeText('1 Window\n\t2 Button "Export"');
        const current = yield* f.windows.run({ ...snapshot, app }, first, undefined, true);
        expect(current.handoff).not.toMatch(/changed|match/);
        expect(current.userDemonstration).toBe(meaning);
        expect(
          (yield* f.windows.control({ op: "status", threadId: first })).incompleteView,
        ).toBeUndefined();
      }
      expect(f.sends).toHaveLength(0);
    }),
);

it.effect("keeps takeover available when it cannot read the exact starting window", () =>
  Effect.gen(function* () {
    const f = yield* setup("windows");
    const app = yield* f.attachB;
    const initial = yield* f.windows.run({ ...snapshot, app }, first);
    f.setSnapshotWindow(windowA);
    const { grant } = yield* f.windows.control({ op: "take", threadId: first });
    expect(grant?.mode).toBe("user");
    expect(
      (yield* Effect.flip(f.windows.run({ ...click, app }, first, initial.snapshot?.id))).code,
    ).toBe("user_turn");

    f.setSnapshotWindow(windowB);
    const returned = yield* f.windows.control({
      op: "resume",
      threadId: first,
      selector: app.selector,
      takeoverId: grant!.takeoverId!,
      meaning: "The selected item was corrected",
    });
    expect(returned.continuationId).toBeTruthy();
    const current = yield* f.windows.run({ ...snapshot, app }, first, undefined, true);
    expect(current.handoff).toBe("No starting observation was available for the user handoff.");
    expect(current.userDemonstration).toBe("The selected item was corrected");
    expect(f.sends).toHaveLength(0);
  }),
);

it.effect("keeps a failed return paused until an explicit retry verifies the current window", () =>
  Effect.gen(function* () {
    const f = yield* setup("macos");
    const app = yield* f.attachB;
    const taken = yield* f.windows.control({ op: "take", threadId: first });
    const resume = f.windows.control({
      op: "resume",
      threadId: first,
      selector: app.selector,
      takeoverId: taken.grant!.takeoverId!,
      meaning: "I corrected the selection.",
    });
    f.refuse("window_stale");
    const failure = yield* Effect.flip(resume);
    expect(failure.message).toContain("Return to agent");
    expect(failure.message).not.toContain("Private app content");
    expect(yield* f.windows.control({ op: "status", threadId: first })).toEqual(taken);
    expect(f.windows.windowAccess(first)).toBe("paused");
    f.refuse();
    const verified = yield* resume;
    expect(verified.continuationId).toBeTruthy();
    expect(yield* resume).toEqual(verified);
    const next = yield* f.windows.run({ ...snapshot, app }, first, undefined, true);
    expect(next.userDemonstration).toBe("I corrected the selection.");
    expect(f.sends).toHaveLength(0);
  }),
);

it.effect("rejects a stale generation, missing selector, or mismatched window observation", () =>
  Effect.gen(function* () {
    const f = yield* setup("macos");
    const app = yield* f.attachB;
    const take = f.windows.control({ op: "take", threadId: first });
    const firstTake = yield* take;
    const latest = yield* take;
    const takeoverId = latest.grant!.takeoverId!;
    expect(takeoverId).not.toBe(firstTake.grant?.takeoverId);
    const input = { op: "resume", threadId: first, meaning: "Export" } as const;
    const packetCount = f.packets.length;
    for (const command of [
      input,
      { ...input, selector: app.selector },
      { ...input, selector: app.selector, takeoverId: firstTake.grant!.takeoverId! },
      { ...input, takeoverId },
      { ...input, selector: "window:replaced", takeoverId },
    ]) {
      expect((yield* Effect.flip(f.windows.control(command))).code).toBe("window_stale");
    }
    expect(f.packets).toHaveLength(packetCount);

    const resume = f.windows.control({ ...input, selector: app.selector, takeoverId });
    f.setSnapshotWindow(windowA);
    expect((yield* Effect.flip(resume)).code).toBe("window_stale");
    expect(f.windows.get(first)).toEqual(latest.grant);
    f.replace();
    expect(yield* Effect.flip(resume)).toMatchObject({
      code: "window_stale",
      message: expect.stringContaining("Return to agent"),
    });
    expect(f.windows.get(first)).toEqual(latest.grant);
  }),
);

for (const op of ["take", "revoke"] as const) {
  it(`blocks a verified return when ${op} supersedes the read in flight`, async () => {
    const f = await Effect.runPromise(setup("windows"));
    const { selector } = await Effect.runPromise(f.attachB);
    const { grant } = await Effect.runPromise(f.windows.control({ op: "take", threadId: first }));
    const started = Promise.withResolvers<AbortSignal>();
    const release = Promise.withResolvers<void>();
    f.holdSnapshot((signal) => {
      started.resolve(signal);
      return release.promise;
    });
    const returning = Effect.runPromise(
      Effect.flip(
        f.windows.control({
          op: "resume",
          threadId: first,
          selector,
          takeoverId: grant!.takeoverId!,
          meaning: "Export",
        }),
      ),
    );
    const signal = await started.promise;
    const aborted = Promise.withResolvers<void>();
    signal.addEventListener("abort", () => aborted.resolve(), { once: true });
    const superseding = Effect.runPromise(f.windows.control({ op, threadId: first, selector }));
    await aborted.promise;
    release.resolve();
    expect((await returning).code).toBe("window_stale");
    const result = await superseding;
    if (op === "take") {
      expect(result.grant?.mode).toBe("user");
      expect(result.grant?.takeoverId).not.toBe(grant?.takeoverId);
    } else {
      expect(result.grant).toBeNull();
    }
    expect(result.continuationId).toBeUndefined();
  });
}

it.effect("reveals only the current native attachment on a human request", () =>
  Effect.gen(function* () {
    const { windows, attachB, packets, replace } = yield* setup("windows");
    const { selector } = yield* attachB;
    const reveal = windows.control({ op: "reveal", selector, threadId: first });
    yield* windows.control({ op: "take", threadId: first });
    expect((yield* reveal).grant?.mode).toBe("user");
    expect(packets.at(-1)).toEqual({ op: "focusApp", app: { kind: "window", id: windowB.id } });
    expect(
      (yield* Effect.flip(windows.control({ op: "reveal", selector, threadId: second }))).code,
    ).toBe("window_stale");
    replace();
    expect((yield* Effect.flip(reveal)).code).toBe("window_stale");
    yield* windows.control({ op: "revoke", threadId: first });
    const count = packets.length;
    expect((yield* Effect.flip(reveal)).code).toBe("window_stale");
    expect(packets.length).toBe(count);
  }),
);
