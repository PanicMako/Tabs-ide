import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { DESKTOP_PHYSICAL_INPUT_STOPPED, DESKTOP_STOP_PHYSICAL_INPUT } from "@tabs/contracts";
import type {
  NativeComputerCommand,
  NativeComputerCapabilities,
  NativeComputerState,
  NativeWindowFrame,
  NativeWindowGrant,
} from "@tabs/contracts";
import { unlinkSync } from "node:fs";
import * as Semaphore from "effect/Semaphore";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { runProcess } from "../processRunner.ts";
import type { AppSelector, ComputerRequest } from "./commands.ts";
import { pngDimensions } from "./commands.ts";
import {
  buildRuntimeInvocation,
  RUNTIME_TIMEOUT_MS,
  runtimePlatformSupported,
} from "./runtimeInvocation.ts";
import { ensureWindowsRuntime } from "./windowsRuntime.ts";
import {
  parseRuntimeResponse,
  runtimeFailure,
  toDiffable,
  type RuntimeAppInfo,
  type RuntimeSnapshot,
  type RuntimeSuccess,
  type TextPage,
} from "./runtimeResponse.ts";
import { ComputerTreeBaselines, diffComputerTreeText } from "./treeDiff.ts";
import { hasWaitCondition, treeUnchanged, type WaitCondition } from "./treeQuery.ts";
import {
  describeVerification,
  sameObservation,
  sameWindowLayout,
  verificationState,
} from "./verification.ts";
import { validControl, type ControlMatch } from "./controlMatch.ts";
import {
  DEFAULT_QUERY_MAX_ELEMENTS,
  treePage,
  treeBytes,
  MAX_TREE_BYTES,
  type TreePage,
} from "./treePage.ts";
import { observeUntil } from "./observeUntil.ts";

import { ComputerUseError } from "./ComputerUseError.ts";
import { NativeWindows, type NativeResult } from "./nativeWindows.ts";
import type { WindowImage } from "./windowImage.ts";

export { ComputerUseError };

export interface ComputerPermissionStatus {
  readonly platformSupported: boolean;
  readonly runtimeAvailable: boolean;
  readonly accessibility: boolean;
  readonly capabilities?: NativeComputerCapabilities;
  readonly screenRecording: "granted" | "denied" | "unknown";
  readonly maturity?: "stable" | "preview";
  readonly maturityNote?: string;
}

export const WINDOWS_PREVIEW_NOTE = "Preview on Windows: not yet verified on a live desktop.";
export const WAYLAND_PREVIEW_NOTE =
  "Preview on Wayland: window capture and physical input are unavailable.";

function runtimeMaturity(
  platform: NodeJS.Platform,
  session?: NativeComputerCapabilities["session"],
) {
  const note =
    platform === "win32"
      ? WINDOWS_PREVIEW_NOTE
      : session === "wayland"
        ? WAYLAND_PREVIEW_NOTE
        : undefined;
  return note
    ? { maturity: "preview" as const, maturityNote: note }
    : { maturity: "stable" as const };
}

/** Marks platforms whose native control is simulated or limited, without changing availability. */
export function withMaturity(
  platform: NodeJS.Platform,
  status: ComputerPermissionStatus,
): ComputerPermissionStatus {
  const maturity = runtimeMaturity(platform, status.capabilities?.session);
  return {
    ...status,
    ...maturity,
    ...(status.capabilities
      ? {
          capabilities: {
            ...status.capabilities,
            ...maturity,
            details: maturity.maturityNote
              ? `${maturity.maturityNote} ${status.capabilities.details}`
              : status.capabilities.details,
          },
        }
      : {}),
  };
}

export interface ComputerOutcome {
  readonly action?: string;
  readonly note?: string;
  readonly frontmost?: boolean | null;
  readonly textPage?: TextPage;
  readonly observationId?: string;
  readonly handoff?: string;
  readonly userDemonstration?: string;
  readonly delivery?: "background" | "foreground";
  /** Whether the action's effect was confirmed; see verification.ts. */
  readonly verification?: string;
  readonly verificationState?: "verified" | "unchanged" | "unverified";
  readonly tree?: string;
  readonly treeIsDiff: boolean;
  readonly baseObservationId?: string;
  readonly screenshot?: WindowImage;
  readonly imageUnavailable?: string;
  readonly windowSize?: Pick<NativeWindowFrame, "width" | "height">;
  readonly elementCount?: number;
  readonly truncated?: boolean;
  readonly nextElementIndex?: number;
  readonly matchingIndexes?: readonly number[];
  readonly matchCount?: number;
  readonly focusedElementIndex?: number | null;
  readonly app?: RuntimeAppInfo;
}

export interface ObservationOptions {
  readonly treeDiff?: boolean;
  readonly query?: string | undefined;
  readonly control?: ControlMatch | undefined;
  readonly startElementIndex?: number | undefined;
  readonly expect?:
    | (WaitCondition & {
        readonly timeoutMs?: number | undefined;
        readonly visualChange?: { readonly stable?: boolean } | undefined;
      })
    | undefined;
  readonly observationId?: string | undefined;
  readonly imageId?: string | undefined;
  readonly includeImage?: boolean | undefined;
  readonly region?: NativeWindowFrame | undefined;
}

/** Runs the platform script runtime with one JSON request; swapped out in tests. */
export type RuntimeInvoker = (
  request: ComputerRequest,
  platform: NodeJS.Platform,
  signal?: AbortSignal,
) => Promise<{ stdout: string; stderr: string }>;

class WindowsRuntimeUnavailableError extends Error {}

const processInvoker: RuntimeInvoker = async (request, platform, signal) => {
  let windowsRuntime: string | undefined;
  if (platform === "win32") {
    try {
      windowsRuntime = await NodeFSP.readFile(await ensureWindowsRuntime(), "utf8");
    } catch (cause) {
      throw new WindowsRuntimeUnavailableError("Could not load the Windows computer-use runtime.", {
        cause,
      });
    }
  }
  const dir =
    signal &&
    request.native &&
    (await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "tabs-native-input-")));
  const controlFile = dir && NodePath.join(dir, "active");
  const cancel = () => {
    if (controlFile) {
      try {
        unlinkSync(controlFile);
      } catch {
        // The invocation may already have removed its private directory.
      }
    }
  };
  try {
    if (controlFile) await NodeFSP.writeFile(controlFile, "", { mode: 0o600 });
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) throw new Error("Native window access was withdrawn.");
    const invocation = buildRuntimeInvocation(
      platform,
      controlFile ? { ...request, controlFile } : request,
      windowsRuntime,
    );
    const result = await runProcess(invocation.command, invocation.args, {
      // These are executables. On Windows cmd.exe discards long request variables.
      shell: false,
      stdin: invocation.stdin,
      env: { ...process.env, ...invocation.env },
      timeoutMs: RUNTIME_TIMEOUT_MS,
      allowNonZeroExit: true,
      // Mutation runtimes release input themselves when the control file disappears.
      ...(!request.native ||
      request.op === "snapshot" ||
      request.op === "screenshot" ||
      request.op === "windowFrame" ||
      request.op === "readText"
        ? { signal }
        : {}),
    });
    if (result.timedOut) throw new Error("The desktop runtime timed out.");
    return { stdout: result.stdout, stderr: result.stderr };
  } finally {
    signal?.removeEventListener("abort", cancel);
    if (dir) await NodeFSP.rm(dir, { force: true, recursive: true });
  }
};

const unsupported = () =>
  new ComputerUseError({
    code: "unsupported_capability",
    message: "Computer use is available on macOS, Windows and Linux only.",
  });

// A failed selection read must never relay native diagnostics containing
// document text or the usual recovery advice to inspect the whole window.
function selectionFailure(error: ComputerUseError) {
  const reason = (() => {
    switch (error.code) {
      case "user_turn":
        return "The user has control or access changed.";
      case "window_stale":
      case "window_not_found":
      case "window_grant_required":
        return "The attached window is unavailable.";
      case "stale_observation":
      case "focus_changed":
      case "element_not_found":
        return "The field, focus or selection changed.";
      case "sensitive_field":
      case "app_blocked":
        return "The selection is protected.";
      case "selection_too_long":
        return "The selection exceeds 10,000 UTF-16 units. Ask the user to select a shorter passage.";
      case "permission_denied":
        return "The app denied access to the selection.";
      default:
        return "Tabs could not verify a single text selection in the attached window.";
    }
  })();
  return new ComputerUseError({
    code: error.code,
    message: `${reason} No text was returned. Stop and tell the user. Do not read the rest of the window.`,
  });
}

export const DEFAULT_WAIT_TIMEOUT_MS = 8_000;
export const MAX_WAIT_TIMEOUT_MS = 20_000;
const boundedTimeout = (timeout: number) => Math.min(Math.max(timeout, 500), MAX_WAIT_TIMEOUT_MS);

function pageFields(page: TreePage) {
  return {
    tree: page.text,
    ...(page.nextElementIndex === undefined ? {} : { nextElementIndex: page.nextElementIndex }),
    ...(page.matchingIndexes === undefined ? {} : { matchingIndexes: page.matchingIndexes }),
    ...(page.matchCount === undefined ? {} : { matchCount: page.matchCount }),
  };
}

function observationFields(snapshot: RuntimeSnapshot) {
  return {
    observationId: snapshot.id,
    truncated: snapshot.truncated,
    windowSize: { width: snapshot.window.frame.width, height: snapshot.window.frame.height },
  };
}

const invalid = (message: string) => new ComputerUseError({ code: "invalid_argument", message });

function visualChangeNote(stable?: boolean) {
  return [
    stable
      ? "The changed region matched across two consecutive samples."
      : "Pixels changed in the last screenshot region.",
    "Inspect the image before deciding what happened. Zoom with its new imageId and changes.pixelBounds, or take a fresh snapshot for updated controls.",
  ].join(" ");
}

function compactChanges(before: RuntimeSnapshot, after: RuntimeSnapshot) {
  if (
    !sameWindowLayout(before, after) ||
    before.truncated ||
    after.truncated ||
    !before.elements ||
    !after.elements
  )
    return undefined;
  const diff = diffComputerTreeText(before.treeText, after.treeText, {
    before: before.elements,
    after: after.elements,
  });
  return diff && treeBytes(diff.text) <= MAX_TREE_BYTES ? diff : undefined;
}

export class ComputerUse extends Context.Service<
  ComputerUse,
  {
    /** Runs an app-bound operation and folds the resulting tree into a diff against the last one. */
    readonly control: (
      input: NativeComputerCommand,
      authorize?: Effect.Effect<void, ComputerUseError>,
    ) => Effect.Effect<NativeComputerState, ComputerUseError>;
    readonly revokeAll: Effect.Effect<void>;
    readonly stopPhysicalInput: Effect.Effect<boolean>;
    readonly revokeThread: (threadId: string) => Effect.Effect<void>;
    readonly grant: (
      threadId: string,
    ) => (NativeWindowGrant & { readonly userDemonstration?: string }) | undefined;
    readonly hasPendingReturn: NativeWindows["hasPendingReturn"];
    readonly windowAccess: NativeWindows["windowAccess"];
    readonly execute: (
      request: ComputerRequest,
      session: string,
      options?: ObservationOptions,
    ) => Effect.Effect<ComputerOutcome, ComputerUseError>;
    /** Polls the app's tree until the condition holds, or fails with `wait_timeout`. */
    readonly wait: (
      app: AppSelector,
      condition: WaitCondition & {
        readonly visualChange?:
          | { readonly observationId: string; readonly imageId: string; readonly stable?: boolean }
          | undefined;
      },
      timeoutMs?: number,
      session?: string,
    ) => Effect.Effect<ComputerOutcome, ComputerUseError>;
    readonly permissions: Effect.Effect<ComputerPermissionStatus>;
    readonly screenshot: (
      app: AppSelector,
      session?: string,
      observationId?: string,
      options?: {
        readonly region?: NativeWindowFrame;
        readonly imageId?: string;
        readonly elementIndex?: number;
        readonly save?: boolean;
      },
    ) => Effect.Effect<
      {
        readonly path?: string;
        readonly observationId?: string;
        readonly screenshot?: WindowImage;
        readonly width: number | null;
        readonly height: number | null;
        readonly note: string;
      },
      ComputerUseError
    >;
  }
>()("t3/computerUse/ComputerUse") {}

export const make = Effect.fn("ComputerUse.make")(function* (
  invoke: RuntimeInvoker = processInvoker,
  platform: NodeJS.Platform = process.platform,
) {
  // The runtime drives the one real keyboard and pointer, so operations never overlap.
  const gate = yield* Semaphore.make(1);
  const baselines = new ComputerTreeBaselines();
  const supported = runtimePlatformSupported(platform);

  const invokeRuntime = (request: ComputerRequest, access?: AbortSignal) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const cancellation = new AbortController();
        const signal = access
          ? AbortSignal.any([access, cancellation.signal])
          : cancellation.signal;
        const result = Promise.resolve().then(() => {
          signal.throwIfAborted();
          return invoke(request, platform, signal);
        });
        return { cancellation, result };
      }),
      ({ result }) =>
        Effect.tryPromise({
          try: () => result,
          catch: (cause) =>
            cause instanceof WindowsRuntimeUnavailableError
              ? new ComputerUseError({ code: "runtime_unavailable", message: cause.message })
              : runtimeFailure({ code: "accessibility_error" }),
        }),
      ({ cancellation, result }) =>
        Effect.promise(async () => {
          cancellation.abort();
          // Hold the desktop gate until the runtime has released its input and exited.
          await result.catch(() => undefined);
        }),
    ).pipe(
      Effect.map(({ stdout, stderr }) => parseRuntimeResponse(stdout, stderr)),
      Effect.flatMap((response) =>
        response.ok
          ? Effect.succeed<RuntimeSuccess>(response)
          : Effect.fail(runtimeFailure(response)),
      ),
    );

  const native = new NativeWindows(invokeRuntime, gate);
  const call = (
    request: ComputerRequest,
    session?: string,
    observationId?: string,
    reportHandoff = false,
    imageId?: string,
  ): Effect.Effect<NativeResult, ComputerUseError> =>
    "app" in request && request.app.kind === "attachment"
      ? native.run({ ...request, app: request.app }, session ?? "", observationId, reportHandoff, {
          imageId,
        })
      : gate.withPermits(1)(invokeRuntime(request));

  const dispatch = (
    request: ComputerRequest,
    session: string,
    options?: ObservationOptions,
  ): Effect.Effect<NativeResult, ComputerUseError> => {
    if (request.op === "readText") {
      if (request.app.kind !== "attachment")
        return Effect.fail(
          new ComputerUseError({
            code: "window_grant_required",
            message: "Read text only from an attached window.",
          }),
        );
      if (
        options?.includeImage ||
        options?.region ||
        options?.imageId ||
        options?.expect ||
        options?.startElementIndex !== undefined
      )
        return Effect.fail(invalid("Read text separately from window pages, images and input."));
      const read = call(request, session, options?.observationId);
      return request.selectionOnly ? read.pipe(Effect.mapError(selectionFailure)) : read;
    }
    if (options?.control && !validControl(options.control))
      return Effect.fail(
        invalid("Specify a nonempty control role or label, and omit empty filters."),
      );
    if (options?.startElementIndex !== undefined) {
      if (
        request.op !== "snapshot" ||
        request.app.kind !== "attachment" ||
        !options.observationId ||
        request.rootElementIndex !== undefined ||
        options.includeImage ||
        options.region ||
        !Number.isInteger(options.startElementIndex) ||
        options.startElementIndex < 1
      )
        return Effect.fail(
          invalid(
            "For a page, pass the current observationId, a positive startElementIndex and optional filters. Request a fresh snapshot for a new image or subtree.",
          ),
        );
      return native
        .cached(request.app, session, options.observationId)
        .pipe(Effect.map((snapshot) => ({ ok: true as const, snapshot })));
    }
    const expected = options?.expect;
    if (expected?.visualChange) {
      const { visualChange: _visual, timeoutMs: _timeout, ...semantic } = expected;
      if (
        !(request.op === "click" || request.op === "drag" || request.op === "scroll") ||
        request.app.kind !== "attachment" ||
        !options?.imageId ||
        options.region ||
        Object.values(semantic).some((value) => value !== undefined)
      )
        return Effect.fail(
          invalid("Use expect.visualChange alone with pixel input and the current imageId."),
        );
      return native.run({ ...request, app: request.app }, session, options.observationId, true, {
        imageId: options.imageId,
        expectImageChange: true,
      });
    }
    if (expected) {
      if (
        !("app" in request) ||
        request.app.kind !== "attachment" ||
        !["click", "key", "drag", "scroll", "secondaryAction"].includes(request.op) ||
        !hasWaitCondition(expected)
      )
        return Effect.fail(
          invalid(
            "Use expect with a specific post-action control, text, enabled label, absent text or window title.",
          ),
        );
      const app = request.app;
      return Effect.gen(function* () {
        const signal = native.signal(session);
        const result = yield* native.run(
          { ...request, app },
          session,
          options.observationId,
          true,
          {
            imageId: options.imageId,
            expect: expected,
          },
        );
        if (!result.action || !result.snapshot || !result.before) return result;
        yield* native.beginVerification(session, result.snapshot);
        const previous = result.before.snapshot;
        const { snapshot, matched } = yield* observeUntil(
          (current) =>
            native
              .run(
                { op: "snapshot", app, maxNodes: result.before?.maxNodes ?? 600 },
                session,
                current?.id,
                false,
                { followUp: true },
              )
              .pipe(Effect.map((response) => response.snapshot)),
          expected,
          boundedTimeout(expected.timeoutMs ?? 3_000),
          signal,
          result.snapshot,
        ).pipe(
          Effect.mapError(
            (error) =>
              new ComputerUseError({
                code: error.code,
                message: `Input was sent before verification stopped. Do not repeat it. ${error.message}`,
              }),
          ),
        );
        if (!snapshot) return result;
        const verification = matched
          ? {
              state: "verified" as const,
              detail: expected.stable
                ? "The requested condition held on two consecutive reads after input. It was absent in the starting observation."
                : "The requested condition was observed after input. It was absent in the starting observation.",
            }
          : {
              state: "unverified" as const,
              detail: expected.stable
                ? "Two consecutive reads did not confirm the expected change before the deadline. Check the current state. Do not repeat the input blindly."
                : "The expected change was not observed before the deadline. Inspect the latest state before considering another action. Do not repeat the input blindly.",
            };
        const action = { ...result.action, verification };
        native.recordVerification(
          session,
          snapshot,
          verificationState(action, sameObservation(previous, snapshot)),
        );
        return {
          ...result,
          snapshot,
          action,
          ...(matched?.indexes.size ? { verifiedIndexes: matched.indexes } : {}),
        };
      }).pipe(Effect.scoped);
    }
    return call(request, session, options?.observationId, true, options?.imageId);
  };

  function present(
    response: NativeResult,
    request: ComputerRequest,
    session: string,
    options?: ObservationOptions,
  ): ComputerOutcome {
    const snapshot = response.snapshot;
    const attached = "app" in request && request.app.kind === "attachment";
    if (attached && request.op === "readText" && response.textPage) {
      const observationId = response.selectionId ?? options?.observationId;
      return {
        textPage: response.textPage,
        treeIsDiff: false,
        ...(observationId ? { observationId } : {}),
      };
    }
    if (attached && request.op === "windowFrame") {
      const frontmost = typeof response.frontmost === "boolean" ? response.frontmost : null;
      const grant = native.get(session);
      const note = grant?.readOnly
        ? "This window is read-only. Checking focus does not raise it or allow input."
        : !grant?.foreground
          ? "Only accessibility actions are allowed. Checking focus does not raise the window."
          : frontmost === true
            ? "The attached window is in front. Tabs will recheck the target before physical input."
            : "Use accessibility actions or ask the user to choose Show attached window before physical input.";
      return { frontmost, note, treeIsDiff: false };
    }
    const applied =
      attached ||
      snapshot === undefined ||
      // A subtree is not a whole window, so it must not become the baseline for diffs.
      (request.op === "snapshot" && request.rootElementIndex !== undefined)
        ? undefined
        : baselines.apply(
            toDiffable(session, snapshot),
            options?.treeDiff ?? request.op !== "snapshot",
          );
    const before = response.before;
    const unchanged =
      before && !before.subtree && snapshot
        ? sameObservation(before.snapshot, snapshot)
        : applied?.diff !== undefined
          ? treeUnchanged(applied.treeText)
          : undefined;
    // Keep the normal view for small results. In a large window the first page
    // can omit the control that proved the outcome, so show that evidence with
    // its ancestors instead. Only displayed indexes may authorize the next step.
    const evidence = response.verifiedIndexes;
    const focusEvidence =
      evidence &&
      snapshot &&
      (evidence.size > DEFAULT_QUERY_MAX_ELEMENTS || treeBytes(snapshot.treeText) > MAX_TREE_BYTES);
    const nativeDiff =
      snapshot &&
      !focusEvidence &&
      before?.presented &&
      options?.treeDiff !== false &&
      !options?.query &&
      !options?.control
        ? compactChanges(before.snapshot, snapshot)
        : undefined;
    // Identical rendered text can hide replacement controls with new native references.
    const useDiff = nativeDiff && (nativeDiff.changed || nativeDiff.removed || unchanged);
    const base = {
      ...(response.action === undefined
        ? {}
        : {
            action: response.action.fallbackReason
              ? `${response.action.detail} (${response.action.fallbackReason})`
              : response.action.detail,
            ...(response.action.delivery === undefined
              ? {}
              : { delivery: response.action.delivery }),
            verification: describeVerification(response.action, unchanged),
            verificationState: verificationState(response.action, unchanged),
          }),
      ...(response.app === undefined ? {} : { app: response.app }),
    };
    if (response.apps !== undefined) {
      return {
        ...base,
        tree: response.apps
          .map(
            (app) =>
              `${app.name} | ${app.bundleId ?? "no bundle id"} | pid ${app.pid}${app.active ? " | frontmost" : ""}`,
          )
          .join("\n"),
        treeIsDiff: false,
      };
    }
    if (snapshot === undefined) return { ...base, treeIsDiff: false };
    const tree = useDiff ? nativeDiff.text : (applied?.treeText ?? snapshot.treeText);
    const page: TreePage = focusEvidence
      ? treePage(tree, { matches: evidence })
      : evidence
        ? {
            text: tree,
            matchCount: evidence.size,
            matchingIndexes: [...evidence].sort((a, b) => a - b),
          }
        : attached || options?.query || options?.control
          ? treePage(tree, options)
          : { text: tree };
    if (attached) native.markPresented(session, snapshot.id, page.shown);
    return {
      ...base,
      ...pageFields(page),
      treeIsDiff: !!useDiff || (applied?.diff !== undefined && options?.query === undefined),
      ...(useDiff && before ? { baseObservationId: before.snapshot.id } : {}),
      ...(attached ? observationFields(snapshot) : {}),
      ...(response.handoff ? { handoff: response.handoff } : {}),
      ...(response.userDemonstration ? { userDemonstration: response.userDemonstration } : {}),
      elementCount: snapshot.elementCount,
      focusedElementIndex: snapshot.focusedElementIndex,
      app: snapshot.app,
    };
  }

  const execute: ComputerUse["Service"]["execute"] = (request, session, options) =>
    !supported
      ? Effect.fail(unsupported())
      : dispatch(request, session, options).pipe(
          Effect.flatMap((response) => {
            const outcome = present(response, request, session, options);
            const visual = options?.expect?.visualChange;
            if (
              !(options?.includeImage || options?.region || visual) ||
              !("app" in request) ||
              request.app.kind !== "attachment" ||
              !outcome.observationId
            )
              return Effect.succeed(outcome);
            const app = request.app;
            const observationId = outcome.observationId;
            const previous = response.before?.image;
            // Reuse an explicit crop, even if it filled the old window. A whole-window
            // request follows the new frame. Compare only the same observed layout.
            const region =
              options?.region ?? (previous?.wholeWindow ? undefined : previous?.region);
            const comparable =
              previous &&
              response.before &&
              response.snapshot &&
              sameWindowLayout(response.before.snapshot, response.snapshot)
                ? previous
                : undefined;
            const unconfirmed = (message: string): ComputerOutcome => ({
              ...outcome,
              verificationState: "unverified",
              verification:
                "unverified: Input was sent. Do not repeat it. Inspect the current state before continuing.",
              imageUnavailable: message,
            });
            return Effect.gen(function* () {
              if (visual && response.snapshot) {
                yield* native.beginVerification(session, response.snapshot);
                if (!comparable)
                  return unconfirmed("The window changed after input. Take a fresh snapshot.");
              }
              return yield* native
                .capture(app, session, observationId, {
                  ...(region ? { region } : {}),
                  ...(comparable ? { previous: comparable } : {}),
                  ...(visual && comparable
                    ? {
                        waitForChange: {
                          imageId: comparable.imageId,
                          timeoutMs: boundedTimeout(
                            options?.expect?.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS,
                          ),
                          ...visual,
                        },
                      }
                    : {}),
                  followUp: true,
                })
                .pipe(
                  Effect.map(({ screenshot }): ComputerOutcome => {
                    if (visual) {
                      return {
                        ...outcome,
                        screenshot,
                        note: visualChangeNote(visual.stable),
                        verificationState: "unverified",
                        verification:
                          "unverified: The crop changed after input. Inspect the returned PNG before acting again. Do not repeat the input blindly.",
                      };
                    }
                    if (
                      !screenshot.changes?.changedTiles ||
                      outcome.verificationState !== "unchanged"
                    )
                      return { ...outcome, screenshot };
                    // An unchanged accessibility tree is common in canvases. Reflect the
                    // observed difference in the receipt without claiming the action worked.
                    if (response.snapshot)
                      native.recordVerification(session, response.snapshot, "unverified");
                    return {
                      ...outcome,
                      screenshot,
                      verificationState: "unverified",
                      verification: [
                        "unverified: Image pixels changed while the accessibility tree stayed the same.",
                        response.action?.verification?.detail ??
                          "Inspect the updated PNG before acting again. Do not repeat the input blindly.",
                      ].join(" "),
                    };
                  }),
                  // A capture refusal is not a failed click. Never ask the agent to replay the action.
                  Effect.catch((error) => {
                    if (
                      error.code === "user_turn" ||
                      error.code === "window_grant_required" ||
                      error.code === "stale_observation" ||
                      error.code === "window_stale"
                    ) {
                      return Effect.fail(
                        new ComputerUseError({
                          code: error.code,
                          message:
                            request.op === "snapshot"
                              ? error.message
                              : `Input may have landed before capture stopped. Do not repeat it. ${error.message}`,
                        }),
                      );
                    }
                    return Effect.succeed(
                      visual
                        ? unconfirmed(error.message)
                        : { ...outcome, imageUnavailable: error.message },
                    );
                  }),
                );
            }).pipe(Effect.scoped);
          }),
        );

  const wait: ComputerUse["Service"]["wait"] = (app, condition, timeoutMs, session) =>
    Effect.gen(function* () {
      if (!supported) return yield* unsupported();
      const limit = boundedTimeout(timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS);
      const { visualChange, ...semantic } = condition;
      if (visualChange) {
        if (
          app.kind !== "attachment" ||
          !session ||
          Object.values(semantic).some((value) => value !== undefined)
        )
          return yield* invalid(
            "Use visualChange on its own with the last observationId and screenshot.imageId.",
          );
        const { observationId, imageId, stable } = visualChange;
        const { screenshot } = yield* native.capture(app, session, observationId, {
          waitForChange: { imageId, timeoutMs: limit, ...(stable ? { stable } : {}) },
        });
        return {
          observationId,
          screenshot,
          treeIsDiff: false,
          note: visualChangeNote(stable),
        };
      }
      if (!hasWaitCondition(condition))
        return yield* invalid(
          "Pass text, enabled, absent, windowTitle, a control or visualChange to wait for.",
        );
      const { snapshot, matched } = yield* app.kind === "attachment"
        ? native.waitForCondition(app, session ?? "", condition, limit)
        : observeUntil(
            () =>
              call({ op: "snapshot", app, maxNodes: 600 }, session).pipe(
                Effect.map((response) => response.snapshot),
              ),
            condition,
            limit,
            undefined,
          );
      if (!snapshot || !matched) {
        return yield* new ComputerUseError({
          code: "wait_timeout",
          message: condition.stable
            ? `Two consecutive reads did not confirm the condition within ${limit} ms. Check a fresh snapshot.`
            : `The condition was not observed within ${limit} ms. Take a fresh snapshot to see what the app shows.`,
        });
      }
      const page = treePage(
        snapshot.treeText,
        matched.indexes.size ? { matches: matched.indexes } : {},
      );
      if (app.kind === "attachment" && session)
        native.markPresented(session, snapshot.id, page.shown);
      return {
        ...pageFields(page),
        treeIsDiff: false,
        ...(condition.stable ? { note: "The requested state held on two consecutive reads." } : {}),
        ...(app.kind === "attachment" ? observationFields(snapshot) : {}),
        elementCount: snapshot.elementCount,
        focusedElementIndex: snapshot.focusedElementIndex,
        app: snapshot.app,
      };
    });

  const permissions: ComputerUse["Service"]["permissions"] = !supported
    ? Effect.succeed({
        platformSupported: false,
        runtimeAvailable: false,
        accessibility: false,
        screenRecording: "unknown" as const,
      })
    : call({ op: "permissions" }).pipe(
        Effect.map((response) =>
          withMaturity(platform, {
            platformSupported: true,
            runtimeAvailable: true,
            ...(response.permissions?.capabilities
              ? { capabilities: response.permissions.capabilities }
              : {}),
            accessibility: response.permissions?.accessibility ?? false,
            screenRecording: response.permissions?.screenRecording ?? ("unknown" as const),
          }),
        ),
        Effect.catch(() =>
          Effect.succeed(
            withMaturity(platform, {
              platformSupported: true,
              runtimeAvailable: false,
              accessibility: false,
              screenRecording: "unknown" as const,
            }),
          ),
        ),
      );

  const screenshot: ComputerUse["Service"]["screenshot"] = (app, session, observationId, options) =>
    !supported
      ? Effect.fail(unsupported())
      : app.kind === "attachment"
        ? native.capture(app, session ?? "", observationId, options ?? {})
        : Effect.gen(function* () {
            if (
              options?.region ||
              options?.elementIndex !== undefined ||
              options?.imageId !== undefined
            )
              return yield* new ComputerUseError({
                code: "window_grant_required",
                message: "A close-up requires an attached window and the current observation.",
              });
            const dir = yield* Effect.tryPromise({
              try: () => NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "tabs-computer-use-")),
              catch: () =>
                new ComputerUseError({
                  code: "screenshot_failed",
                  message: "Could not create a temp folder.",
                }),
            });
            return yield* Effect.gen(function* () {
              const path = NodePath.join(dir, "window.png");
              if (platform === "darwin") {
                // macOS captures from the server so the Screen Recording grant belongs to Tabs.
                const framed = yield* call({ op: "windowFrame", app });
                const frame = framed.frame;
                if (frame === undefined) {
                  return yield* new ComputerUseError({
                    code: "window_not_found",
                    message: "The app has no window to capture.",
                  });
                }
                const region = [frame.x, frame.y, frame.width, frame.height]
                  .map((value) => Math.round(value))
                  .join(",");
                const captured = yield* Effect.tryPromise({
                  try: () =>
                    runProcess("screencapture", ["-x", "-t", "png", "-R", region, path], {
                      timeoutMs: 10_000,
                      allowNonZeroExit: true,
                    }),
                  catch: () =>
                    new ComputerUseError({
                      code: "screenshot_failed",
                      message: "screencapture could not run.",
                    }),
                });
                if (captured.code !== 0) {
                  return yield* new ComputerUseError({
                    code: "screenshot_failed",
                    message:
                      "Screen capture failed. Check Screen Recording access with computer_permissions.",
                  });
                }
              } else {
                yield* call({ op: "screenshot", app, path }, session, observationId);
              }
              const bytes = yield* Effect.tryPromise({
                try: () => NodeFSP.readFile(path),
                catch: () =>
                  new ComputerUseError({
                    code: "screenshot_failed",
                    message: "No screenshot file was produced. Check computer_permissions.",
                  }),
              });
              const size = pngDimensions(bytes);
              if (!size || size.width <= 0 || size.height <= 0)
                return yield* new ComputerUseError({
                  code: "screenshot_failed",
                  message: "The runtime returned invalid PNG data.",
                });
              return {
                path,
                width: size.width,
                height: size.height,
                note: "Coordinates use the units of the last snapshot. Scale PNG pixels proportionally to the snapshot window width and height.",
              };
            }).pipe(
              Effect.onError(() =>
                Effect.promise(() =>
                  NodeFSP.rm(dir, { force: true, recursive: true }).catch(() => undefined),
                ),
              ),
            );
          });

  return ComputerUse.of({
    execute,
    wait,
    permissions,
    screenshot,
    revokeAll: Effect.asVoid(native.revokeAll()),
    stopPhysicalInput: native.revokeAll("physical"),
    revokeThread: (threadId) => native.revokeThread(threadId),
    grant: (threadId) => native.agentGrant(threadId),
    hasPendingReturn: (threadId, receipt) => native.hasPendingReturn(threadId, receipt),
    windowAccess: (threadId, options) => native.windowAccess(threadId, options),
    control: (input, authorize) =>
      !supported
        ? Effect.fail(unsupported())
        : native.control(input, authorize).pipe(
            Effect.map((state) =>
              state.capabilities
                ? {
                    ...state,
                    capabilities: {
                      ...state.capabilities,
                      ...runtimeMaturity(platform, state.capabilities.session),
                    },
                  }
                : state,
            ),
          ),
  });
});

export const layer = Layer.effect(ComputerUse, make());

/** Desktop parent IPC only. Never give this cross-conversation operation to a provider. */
export function listenForDesktopStop(
  computer: Pick<ComputerUse["Service"], "stopPhysicalInput" | "revokeAll">,
  parent: Pick<NodeJS.EventEmitter, "on" | "off"> & Pick<NodeJS.Process, "send"> = process,
) {
  const onMessage = (message: unknown) => {
    if (message !== DESKTOP_STOP_PHYSICAL_INPUT || !Effect.runSync(computer.stopPhysicalInput))
      return;
    try {
      // The desktop may be exiting. A lost notification never restores access.
      parent.send?.(DESKTOP_PHYSICAL_INPUT_STOPPED, () => {});
    } catch {
      // The parent has already closed the channel.
    }
  };
  // With the parent gone there is no desktop left to manage the grants.
  const onDisconnect = () => Effect.runSync(computer.revokeAll);
  return Effect.acquireRelease(
    Effect.sync(() => {
      parent.on("message", onMessage);
      parent.on("disconnect", onDisconnect);
    }),
    () =>
      Effect.sync(() => {
        parent.off("message", onMessage);
        parent.off("disconnect", onDisconnect);
        onDisconnect();
      }),
  );
}

export const readPermissions = ComputerUse.use((computer) => computer.permissions);
