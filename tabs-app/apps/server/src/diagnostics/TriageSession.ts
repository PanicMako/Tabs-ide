// @effect-diagnostics nodeBuiltinImport:off
import * as NodeOS from "node:os";

import { ServerPrepareTriageError, type ServerTraceDiagnosticsResult } from "@tabs/contracts";
import { HostProcessArchitecture, HostProcessPlatform } from "@tabs/shared/hostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import packageJson from "../../package.json" with { type: "json" };
import { buildTriageContext, buildTriageSeedPrompt } from "../cli/triagePrompt.ts";
import { BOOT_SERVICE_LOG_FILE } from "../cloud/bootService.ts";
import type { ServerDerivedPaths } from "../config.ts";
import { formatRedactedDiagnostics } from "./SupportBundle.ts";
import { readTraceDiagnostics } from "./TraceDiagnostics.ts";

type TriageEntry =
  | { readonly kind: "cli"; readonly launchedAs: string; readonly server: string }
  | { readonly kind: "desktop"; readonly traces: ServerTraceDiagnosticsResult | undefined };

function formatTriageTraceSummary(traces: ServerTraceDiagnosticsResult | undefined): string {
  if (traces === undefined) {
    return formatRedactedDiagnostics({ status: "timed-out" });
  }
  // Trace messages, names, causes, and attributes can contain arbitrary credentials.
  // Keep this snapshot to known values before applying the support-bundle redactor.
  return formatRedactedDiagnostics({
    readAt: DateTime.formatIso(traces.readAt),
    recordCount: traces.recordCount,
    parseErrorCount: traces.parseErrorCount,
    failureCount: traces.failureCount,
    interruptionCount: traces.interruptionCount,
    slowSpanCount: traces.slowSpanCount,
    slowSpanThresholdMs: traces.slowSpanThresholdMs,
    partialFailure: Option.getOrElse(traces.partialFailure, () => false),
    errorKind: Option.map(traces.error, (error) => error.kind).pipe(Option.getOrUndefined),
  });
}

export const writeTriageSession = Effect.fn("triage.writeSession")(function* (input: {
  readonly baseDir: string;
  readonly paths: ServerDerivedPaths;
  readonly entry: TriageEntry;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { baseDir, paths, entry } = input;
  const generatedAt = DateTime.formatIso(yield* DateTime.now);
  const parent = path.join(paths.stateDir, "triage");
  yield* fs.makeDirectory(parent, { mode: 0o700, recursive: true });
  const version = packageJson.version;
  const os = `${yield* HostProcessPlatform} ${yield* HostProcessArchitecture} (${NodeOS.release()})`;
  const directory = yield* fs.makeTempDirectory({
    directory: parent,
    prefix: `${generatedAt.replaceAll(":", "-").replace(".", "-")}-`,
  });
  return yield* Effect.gen(function* () {
    const contextFilePath = path.join(directory, "context.md");
    const promptFilePath = path.join(
      directory,
      entry.kind === "desktop" ? "triage-playbook.md" : "prompt.md",
    );
    const traceSummaryPath =
      entry.kind === "desktop" ? path.join(directory, "trace-summary.json") : undefined;
    if (entry.kind === "desktop" && traceSummaryPath !== undefined) {
      yield* fs.writeFileString(traceSummaryPath, formatTriageTraceSummary(entry.traces), {
        mode: 0o600,
      });
    }
    yield* fs.writeFileString(
      contextFilePath,
      buildTriageContext({
        generatedAt,
        version,
        releaseTag: /^[^-+]+-(?:nightly|preview)\./.test(version)
          ? `v${version} (prerelease build; if this tag does not exist, clone main)`
          : `v${version}`,
        os,
        nodeVersion: process.version,
        launchedAs: entry.kind === "cli" ? entry.launchedAs : "Tabs desktop",
        server: entry.kind === "cli" ? entry.server : `running (pid ${String(process.pid)})`,
        ...(traceSummaryPath === undefined ? {} : { traceSummaryPath }),
        paths: {
          ...paths,
          serviceLogPath: path.join(paths.logsDir, BOOT_SERVICE_LOG_FILE),
          desktopBackendLogGlob: path.join(paths.logsDir, "server-child*.log*"),
          sourceCacheDir: path.join(baseDir, "source"),
        },
      }),
      { mode: 0o600 },
    );
    yield* fs.writeFileString(promptFilePath, buildTriageSeedPrompt(contextFilePath, entry.kind), {
      mode: 0o600,
    });
    return { directory, contextFilePath, promptFilePath };
  }).pipe(
    Effect.onExit((exit) =>
      Exit.isFailure(exit)
        ? fs.remove(directory, { recursive: true }).pipe(Effect.ignore)
        : Effect.void,
    ),
  );
});

export const prepareDesktopTriage = Effect.fn("triage.prepareDesktop")(function* (
  config: ServerDerivedPaths & { readonly baseDir: string; readonly traceMaxFiles: number },
) {
  const traces = yield* readTraceDiagnostics({
    traceFilePath: config.serverTracePath,
    maxFiles: config.traceMaxFiles,
  }).pipe(Effect.timeoutOption("5 seconds"));
  const { promptFilePath } = yield* writeTriageSession({
    baseDir: config.baseDir,
    paths: config,
    entry: { kind: "desktop", traces: Option.getOrUndefined(traces) },
  }).pipe(Effect.mapError(() => new ServerPrepareTriageError()));
  return {
    prompt: `Read the Tabs triage playbook at ${JSON.stringify(promptFilePath)}. Start by asking me what went wrong.`,
  };
});
