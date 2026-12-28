import * as nodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthPeerOperateScope,
  AuthPeerReadScope,
  AuthSessionId,
  EnvironmentId,
  PEER_HANDOFF_PROJECTS_PATH,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type PeerLink,
  type Project,
} from "@tabs/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Etag from "effect/unstable/http/Etag";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";
import * as HttpPlatform from "effect/unstable/http/HttpPlatform";
import { HttpRouter } from "effect/unstable/http";
import { describe, expect, it } from "@effect/vitest";

import * as PendingUploadOwners from "../../assets/PendingUploadOwners.ts";
import { resolveAttachmentPathById } from "../../attachmentStore.ts";
import { EnvironmentAuth } from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import { layerAttachmentUploadRoute } from "../../http.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as ThreadImportService from "../../orchestration-v2/ThreadImportService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { ManagedPolicy } from "../../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { PEER_LINK_SUBJECT, PeerLinks } from "../PeerLinks.ts";
import { PeerThreadOwnership } from "../PeerThreadOwnership.ts";
import * as HandoffGit from "./HandoffGit.ts";
import * as HandoffImport from "./HandoffImport.ts";
import * as HandoffScratch from "./HandoffScratch.ts";
import * as PeerHandoffHttp from "./PeerHandoffHttp.ts";
import * as PeerHandoffTransport from "./PeerHandoffTransport.ts";
import * as ThreadHandoffStore from "./ThreadHandoffStore.ts";

const envId = EnvironmentId.make("env-peer-1");
const tokenOperate = "operate-token";
const tokenReadOnly = "read-token";

describe("PeerHandoffHttp & PeerHandoffTransport", () => {
  it.live(
    "enforces peer operate auth, rejects browser origins, owns uploads, and imports idempotently",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "tabs-peer-http-" });
          const attachmentsDir = nodePath.join(root, "attachments");
          const secretsDir = nodePath.join(root, "secrets");
          const worktreesDir = nodePath.join(root, "worktrees");
          const scratchRoot = nodePath.join(root, "scratch");
          const projectRoot = nodePath.join(root, "repo-alpha");
          const srcScratch = nodePath.join(scratchRoot, "src-scratch");
          const importedScratch = nodePath.join(scratchRoot, "moved-note");

          for (const dir of [
            attachmentsDir,
            secretsDir,
            worktreesDir,
            scratchRoot,
            projectRoot,
            srcScratch,
          ]) {
            yield* fileSystem.makeDirectory(dir, { recursive: true });
          }
          yield* fileSystem.writeFileString(
            nodePath.join(srcScratch, "note.txt"),
            "handoff data\n",
          );

          const packed = yield* HandoffScratch.pack(scratchRoot, srcScratch, root);
          const bundleBytes = yield* fileSystem.readFile(packed.bundlePath);

          const baseConfig = yield* Effect.gen(function* () {
            return yield* ServerConfig.ServerConfig;
          }).pipe(Effect.provide(ServerConfig.layerTest(root, { prefix: "tabs-http-" })));

          const configLayer = ServerConfig.layer({
            ...baseConfig,
            attachmentsDir,
            secretsDir,
            worktreesDir,
          });

          const normalProjectId = ProjectId.make("project-alpha");
          const scratchProjectId = ProjectId.make("project-scratch");
          const now = yield* DateTime.now;
          const projects: Array<Project> = [
            {
              id: normalProjectId,
              title: "Alpha",
              workspaceRoot: projectRoot,
              defaultModelSelection: null,
              scripts: [],
              trackedFolders: [],
              createdAt: now,
              updatedAt: now,
              deletedAt: null,
            } as unknown as Project,
            {
              id: scratchProjectId,
              title: "No project",
              workspaceRoot: scratchRoot,
              defaultModelSelection: null,
              scripts: [],
              trackedFolders: [],
              createdAt: now,
              updatedAt: now,
              deletedAt: null,
            } as unknown as Project,
          ];

          const insertedThreads = new Map<ThreadId, unknown>();
          const events: Array<unknown> = [];
          const grantedOwnership = new Set<string>();

          const sessionOperate = {
            sessionId: AuthSessionId.make("session-operate"),
            subject: PEER_LINK_SUBJECT,
            method: "bearer-access-token" as const,
            scopes: [AuthPeerReadScope, AuthPeerOperateScope],
            issuedAt: now,
            expiresAt: DateTime.add(now, { hours: 1 }),
            revokedAt: null,
          };
          const sessionReadOnly = {
            ...sessionOperate,
            sessionId: AuthSessionId.make("session-readonly"),
            scopes: [AuthPeerReadScope],
          };

          const depsLayer = Layer.mergeAll(
            configLayer,
            ServerSettingsService.layerTest({ linkedEnvironmentsEnabled: true }),
            ServerSecretStore.layer.pipe(
              Layer.provide(configLayer),
              Layer.provide(NodeServices.layer),
            ),
            PendingUploadOwners.layer,
            ThreadHandoffStore.layerMemory,
            Layer.succeed(PeerThreadOwnership, {
              grant: (sessionId: AuthSessionId, threadId: ThreadId) =>
                Effect.sync(() => void grantedOwnership.add(`${sessionId}:${threadId}`)),
              allows: (sessionId: AuthSessionId, threadId: ThreadId) =>
                Effect.succeed(grantedOwnership.has(`${sessionId}:${threadId}`)),
              canRead: (sessionId: AuthSessionId, threadId: ThreadId) =>
                Effect.succeed(grantedOwnership.has(`${sessionId}:${threadId}`)),
            } as never),
            Layer.succeed(ManagedPolicy, {
              managedSettings: null,
              peerLinksDisabled: false,
              cloudConnectDisabled: false,
            } as never),
            Layer.succeed(EnvironmentAuth, {
              authenticateHttpRequest: (request: {
                readonly headers: Record<string, string | undefined>;
              }) => {
                const auth = request.headers.authorization;
                if (auth === `Bearer ${tokenOperate}`) return Effect.succeed(sessionOperate);
                if (auth === `Bearer ${tokenReadOnly}`) return Effect.succeed(sessionReadOnly);
                return Effect.fail({ _tag: "ServerAuthInvalidCredentialError" } as never);
              },
              listSessions: () =>
                Effect.succeed([
                  {
                    sessionId: sessionOperate.sessionId,
                    token: "",
                    method: "bearer-access-token" as const,
                    subject: PEER_LINK_SUBJECT,
                    scopes: sessionOperate.scopes,
                    client: { label: "Workstation", platform: "darwin" },
                  },
                ]),
            } as never),
            Layer.succeed(ProjectService.ProjectService, {
              snapshot: Effect.succeed({ snapshotSequence: 1, projects }),
              getById: (id: ProjectId) =>
                Effect.succeed(Option.fromUndefinedOr(projects.find((p) => p.id === id))),
            } as never),
            Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
              resolve: (cwd: string) =>
                Effect.succeed(
                  cwd === projectRoot ? ({ canonicalKey: "github.com/acme/alpha" } as never) : null,
                ),
            }),
            Layer.succeed(ManagedProjectFolders.ManagedProjectFolders, {
              scratchRoot: Effect.succeed(Option.some(scratchRoot)),
              ensureScratchProject: Effect.succeed({ projectId: scratchProjectId }),
              folderForThread: () => Effect.succeed(Option.some(importedScratch)),
              namedProjectsRoot: root,
              createNamedProject: () => Effect.die("unused"),
            }),
            Layer.succeed(ThreadManagementService.ThreadManagementService, {
              getThreadShell: (threadId: ThreadId) =>
                Effect.succeed(insertedThreads.get(threadId) ?? null),
            } as never),
            Layer.succeed(EventSink.EventSinkV2, {
              write: ({ events: newEvents }: { readonly events: ReadonlyArray<unknown> }) =>
                Effect.sync(() => {
                  events.push(...newEvents);
                  for (const event of newEvents as Array<{
                    type?: string;
                    payload?: { id?: ThreadId };
                  }>) {
                    if (event.type === "thread.created" && event.payload?.id) {
                      insertedThreads.set(event.payload.id, event.payload);
                    }
                  }
                }),
            } as never),
            VcsProcess.layer,
            NodeServices.layer,
          );

          const httpLayer = Layer.mergeAll(
            PeerHandoffHttp.layerRoutes,
            layerAttachmentUploadRoute,
          ).pipe(
            Layer.provideMerge(ThreadImportService.layer),
            Layer.provideMerge(HandoffImport.layer),
            Layer.provideMerge(HandoffGit.layer),
            Layer.provideMerge(depsLayer),
            Layer.provideMerge(
              HttpPlatform.layer.pipe(
                Layer.provideMerge(NodeServices.layer),
                Layer.provideMerge(Etag.layerWeak),
              ),
            ),
          );

          const requestContext = Context.empty() as never;
          const { handler, dispose } = HttpRouter.toWebHandler(httpLayer, { disableLogger: true });
          try {
            // 1. Browser origin header is always rejected.
            const originRes = yield* Effect.promise(() =>
              handler(
                new Request(`https://peer.example${PEER_HANDOFF_PROJECTS_PATH}`, {
                  headers: {
                    authorization: `Bearer ${tokenOperate}`,
                    origin: "https://evil.example",
                  },
                }),
                requestContext,
              ),
            );
            expect(originRes.status).toBe(403);

            // 2. Read-only peer session is refused on operate endpoints.
            const roRes = yield* Effect.promise(() =>
              handler(
                new Request(`https://peer.example${PEER_HANDOFF_PROJECTS_PATH}`, {
                  headers: { authorization: `Bearer ${tokenReadOnly}` },
                }),
                requestContext,
              ),
            );
            expect(roRes.status).toBe(403);

            // 3. Round-trip via PeerHandoffTransport.
            const peerLink: PeerLink = {
              environmentId: envId,
              origin: "https://peer.example",
              access: "operate",
              sessionId: sessionOperate.sessionId,
              label: "Workstation",
              createdAt: now,
              expiresAt: DateTime.add(now, { hours: 1 }),
            } as unknown as PeerLink;

            const mockFetch = Object.assign(
              (input: string | URL | Request, init?: RequestInit) =>
                handler(
                  input instanceof Request
                    ? input
                    : new Request(typeof input === "string" ? input : input.toString(), init),
                  requestContext,
                ),
              { preconnect: () => {} },
            ) as typeof fetch;

            const transportLayer = PeerHandoffTransport.layerHttp.pipe(
              Layer.provide(
                Layer.mock(PeerLinks)({
                  resolve: () =>
                    Effect.succeed({
                      origin: "https://peer.example",
                      token: Redacted.make(tokenOperate),
                      link: peerLink,
                    }),
                }),
              ),
              Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockFetch)),
            );

            yield* Effect.gen(function* () {
              const transport = yield* PeerHandoffTransport.PeerHandoffTransport;

              const listed = yield* transport.listProjects(envId);
              expect(listed.projects).toEqual([
                {
                  id: normalProjectId,
                  title: "Alpha",
                  workspaceRoot: projectRoot,
                  canonicalKey: "github.com/acme/alpha",
                },
              ]);

              // Discard removes an uploaded file before import.
              const throwaway = yield* transport.prepareUpload(envId, {
                name: "throwaway.tar",
                mimeType: "application/x-tar",
                sizeBytes: bundleBytes.byteLength,
              });
              yield* transport.uploadBytes(
                envId,
                throwaway.relativeUrl,
                bundleBytes,
                "application/x-tar",
              );
              expect(
                resolveAttachmentPathById({ attachmentsDir, attachmentId: throwaway.attachmentId }),
              ).not.toBeNull();
              yield* transport.discardUpload(envId, throwaway.attachmentId);
              expect(
                resolveAttachmentPathById({ attachmentsDir, attachmentId: throwaway.attachmentId }),
              ).toBeNull();

              // Real upload + import + idempotent retry.
              const upload = yield* transport.prepareUpload(envId, {
                name: "scratch.tar",
                mimeType: "application/x-tar",
                sizeBytes: bundleBytes.byteLength,
              });
              yield* transport.uploadBytes(
                envId,
                upload.relativeUrl,
                bundleBytes,
                "application/x-tar",
              );

              const importPayload = {
                source: {
                  environmentId: envId,
                  threadId: ThreadId.make("t-origin"),
                  handoffId: "h-roundtrip",
                },
                scratch: upload.attachmentId,
                title: "Roundtrip scratch",
                modelSelection: {
                  instanceId: ProviderInstanceId.makeUnsafe("codex"),
                  model: "gpt-5",
                },
                runtimeMode: "full-access" as const,
                messages: [
                  {
                    role: "user" as const,
                    text: "hello from laptop",
                    createdAt: "2026-12-26T10:00:00.000Z",
                  },
                ],
              };

              const imported = yield* transport.importThread(envId, importPayload);
              expect(imported.created).toBe(true);
              expect(imported.projectId).toBe(scratchProjectId);
              expect(
                yield* fileSystem.readFileString(nodePath.join(importedScratch, "note.txt")),
              ).toBe("handoff data\n");

              const createdThread = insertedThreads.get(imported.threadId) as {
                readonly runtimeMode: string;
              };
              expect(createdThread.runtimeMode).toBe("approval-required");

              const retried = yield* transport.importThread(envId, importPayload);
              expect(retried.created).toBe(false);
              expect(retried.threadId).toBe(imported.threadId);
            }).pipe(Effect.provide(transportLayer));

            yield* Effect.gen(function* () {
              const ownership = yield* PeerThreadOwnership;
              const threadId = Array.from(insertedThreads.keys())[0]!;
              expect(yield* ownership.allows(sessionOperate.sessionId, threadId)).toBe(true);
            }).pipe(Effect.provide(depsLayer));
          } finally {
            yield* Effect.promise(() => dispose());
          }
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );
});
