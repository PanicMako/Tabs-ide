import * as nodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId, ProviderInstanceId, ThreadId } from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { describe, expect, it } from "@effect/vitest";

import * as PendingUploadOwners from "../../assets/PendingUploadOwners.ts";
import { createPendingAttachmentId } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import * as HandoffGit from "./HandoffGit.ts";
import * as HandoffImport from "./HandoffImport.ts";
import * as HandoffScratch from "./HandoffScratch.ts";

describe("HandoffImport", () => {
  it.effect(
    "refuses uploads prepared by another owner and cleans up scratch uploads on commit",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const root = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "tabs-handoff-import-",
          });
          const scratchRoot = nodePath.join(root, "scratch");
          const attachmentsDir = nodePath.join(root, "attachments");
          const worktreesDir = nodePath.join(root, "worktrees");
          const srcFolder = nodePath.join(scratchRoot, "source-note");
          const destFolder = nodePath.join(scratchRoot, "imported-note");
          yield* fileSystem.makeDirectory(srcFolder, { recursive: true });
          yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
          yield* fileSystem.makeDirectory(worktreesDir, { recursive: true });
          yield* fileSystem.writeFileString(
            nodePath.join(srcFolder, "README.md"),
            "hello scratch\n",
          );

          const packed = yield* HandoffScratch.pack(scratchRoot, srcFolder, root);
          const attachmentId = createPendingAttachmentId(".bin");
          const attachmentPath = nodePath.join(attachmentsDir, `${attachmentId}.bin`);
          yield* fileSystem.copyFile(packed.bundlePath, attachmentPath);

          const scratchProjectId = ProjectId.make("project-scratch");
          const ownersLayer = PendingUploadOwners.layer;
          const configLayer = ServerConfig.layerTest(root, { prefix: "tabs-import-" });
          const baseConfig = yield* Effect.gen(function* () {
            return yield* ServerConfig.ServerConfig;
          }).pipe(Effect.provide(configLayer));
          const customConfigLayer = ServerConfig.layer({
            ...baseConfig,
            attachmentsDir,
            worktreesDir,
          });

          const managedFoldersLayer = Layer.succeed(ManagedProjectFolders.ManagedProjectFolders, {
            scratchRoot: Effect.succeed(Option.some(scratchRoot)),
            ensureScratchProject: Effect.succeed({ projectId: scratchProjectId }),
            folderForThread: () => Effect.succeed(Option.some(destFolder)),
            namedProjectsRoot: nodePath.join(root, "projects"),
            createNamedProject: () => Effect.die("unused"),
          });

          const importLayer = HandoffImport.layer.pipe(
            Layer.provideMerge(HandoffGit.layer),
            Layer.provideMerge(VcsProcess.layer),
            Layer.provideMerge(ownersLayer),
            Layer.provideMerge(customConfigLayer),
            Layer.provideMerge(ServerSettingsService.layerTest()),
            Layer.provideMerge(managedFoldersLayer),
            Layer.provideMerge(NodeServices.layer),
          );

          yield* Effect.gen(function* () {
            const owners = yield* PendingUploadOwners.PendingUploadOwners;
            const handoffImport = yield* HandoffImport.HandoffImport;
            yield* owners.record(attachmentId, "owner-a");

            const baseInput = {
              source: {
                environmentId: "env-src" as never,
                threadId: ThreadId.make("t-src"),
                handoffId: "h-1",
              },
              scratch: attachmentId,
              title: "Scratch thread",
              modelSelection: {
                instanceId: ProviderInstanceId.makeUnsafe("codex"),
                model: "gpt-5",
              },
              messages: [],
            };

            const resolved = yield* handoffImport.destination(baseInput, "owner-b");
            expect(resolved.projectId).toBe(scratchProjectId);
            const wrongOwner = yield* Effect.flip(resolved.workspace!(ThreadId.make("t-dest")));
            expect(wrongOwner.message).toBe(HandoffImport.UPLOAD_OWNER_REFUSAL);
            expect(yield* fileSystem.exists(attachmentPath)).toBe(true);

            const okResolved = yield* handoffImport.destination(baseInput, "owner-a");
            const workspace = yield* okResolved.workspace!(ThreadId.make("t-dest"));
            expect(workspace.worktreePath).toBe(destFolder);
            expect(yield* fileSystem.readFileString(nodePath.join(destFolder, "README.md"))).toBe(
              "hello scratch\n",
            );
            yield* workspace.commit!;
            expect(yield* fileSystem.exists(attachmentPath)).toBe(false);
            expect(owners.owns(attachmentId, "owner-a")).toBe(false);
          }).pipe(Effect.provide(importLayer));
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );
});
