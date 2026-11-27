import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import { deriveServerPaths } from "../config.ts";
import { prepareDesktopTriage } from "./TriageSession.ts";
import * as TraceDiagnostics from "./TraceDiagnostics.ts";

const services = TraceDiagnostics.layer.pipe(Layer.provideMerge(NodeServices.layer));

it.effect("writes independent desktop sessions with credential-free trace summaries", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-triage-" });
    const paths = yield* deriveServerPaths(baseDir, undefined, { baseDirIsExplicit: true });
    yield* fs.makeDirectory(paths.logsDir, { recursive: true });
    yield* fs.writeFileString(
      paths.serverTracePath,
      JSON.stringify({
        name: "private-span-credential",
        traceId: "trace",
        spanId: "span",
        startTimeUnixNano: "1000000000",
        endTimeUnixNano: "2000000000",
        durationMs: 1000,
        exit: { _tag: "Failure", cause: "private-failure-credential" },
        events: [
          {
            name: "private-warning-credential",
            timeUnixNano: "1500000000",
            attributes: { "effect.logLevel": "Warning", apiKey: "abc" },
          },
        ],
      }) + "\n",
    );

    const config = { ...paths, baseDir, traceMaxFiles: 0 };
    const results = yield* Effect.all(
      [prepareDesktopTriage(config), prepareDesktopTriage(config)],
      { concurrency: "unbounded" },
    );
    const parent = path.join(paths.stateDir, "triage");
    const runs = yield* fs.readDirectory(parent);
    expect(runs).toHaveLength(2);
    for (const run of runs) {
      const directory = path.join(parent, run);
      const context = yield* fs.readFileString(path.join(directory, "context.md"));
      const summary = yield* fs.readFileString(path.join(directory, "trace-summary.json"));
      const playbookPath = path.join(directory, "triage-playbook.md");
      const playbook = yield* fs.readFileString(playbookPath);
      expect(results.some((result) => result.prompt.includes(JSON.stringify(playbookPath)))).toBe(
        true,
      );
      expect(context).toContain("trace-summary.json");
      expect(context).not.toContain(paths.secretsDir);
      expect(context).not.toContain(paths.settingsPath);
      expect(context).not.toContain(paths.dbPath);
      expect(playbook).toContain("Ask the user to supply redacted excerpts");
      expect(JSON.parse(summary)).toMatchObject({ recordCount: 1, failureCount: 1 });
      expect(summary).not.toContain("private-");
      expect(summary).not.toContain("apiKey");
    }
  }).pipe(Effect.provide(services)),
);

it.effect("still prepares a draft when the server has no trace file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-triage-" });
    const paths = yield* deriveServerPaths(baseDir, undefined, { baseDirIsExplicit: true });
    yield* prepareDesktopTriage({ ...paths, baseDir, traceMaxFiles: 0 });
    const parent = path.join(paths.stateDir, "triage");
    const [run] = yield* fs.readDirectory(parent);
    const summary = yield* fs.readFileString(path.join(parent, run!, "trace-summary.json"));
    expect(JSON.parse(summary)).toMatchObject({ errorKind: "trace-file-not-found" });
  }).pipe(Effect.provide(services)),
);

it.effect("returns an opaque error and removes a partial session after a write fails", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "tabs-triage-" });
    const paths = yield* deriveServerPaths(baseDir, undefined, { baseDirIsExplicit: true });
    const error = yield* prepareDesktopTriage({ ...paths, baseDir, traceMaxFiles: 0 }).pipe(
      Effect.provideService(FileSystem.FileSystem, {
        ...fs,
        writeFileString: (name, data, options) =>
          name.endsWith("triage-playbook.md")
            ? Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "writeFileString",
                  pathOrDescriptor: "private-write-target",
                }),
              )
            : fs.writeFileString(name, data, options),
      }),
      Effect.flip,
    );

    expect(error).toMatchObject({ _tag: "ServerPrepareTriageError" });
    expect(JSON.stringify(error)).not.toContain("private-write-target");
    expect(yield* fs.readDirectory(path.join(paths.stateDir, "triage"))).toEqual([]);
  }).pipe(Effect.provide(services)),
);
