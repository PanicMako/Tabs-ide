import * as nodePath from "node:path";
import {
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EnvironmentAuthenticatedPrincipal,
  PEER_HANDOFF_DISCARD_UPLOAD_PATH,
  PEER_HANDOFF_IMPORT_PATH,
  PEER_HANDOFF_PREPARE_UPLOAD_PATH,
  PEER_HANDOFF_PROJECTS_PATH,
  ThreadHandoffDiscardUploadInput,
  ThreadHandoffError,
  ThreadHandoffImportInput,
  ThreadHandoffImportResult,
  ThreadHandoffPeerProjectsResult,
  ThreadHandoffPrepareUploadInput,
  ThreadHandoffPrepareUploadResult,
  type ThreadLinkOrigin,
} from "@tabs/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import {
  deletePendingAttachment,
  issueAttachmentUploadUrl,
} from "../../assets/AttachmentUpload.ts";
import * as PendingUploadOwners from "../../assets/PendingUploadOwners.ts";
import { EnvironmentAuth } from "../../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../../config.ts";
import * as ThreadImportService from "../../orchestration-v2/ThreadImportService.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import { requirePeerSession } from "../PeerLinksHttp.ts";
import { PeerThreadOwnership } from "../PeerThreadOwnership.ts";
import * as HandoffImport from "./HandoffImport.ts";

const decodePrepareUpload = Schema.decodeUnknownEffect(ThreadHandoffPrepareUploadInput);
const decodeDiscardUpload = Schema.decodeUnknownEffect(ThreadHandoffDiscardUploadInput);
const decodeImport = Schema.decodeUnknownEffect(ThreadHandoffImportInput);
const encodeProjects = Schema.encodeUnknownEffect(ThreadHandoffPeerProjectsResult);
const encodePrepareUpload = Schema.encodeUnknownEffect(ThreadHandoffPrepareUploadResult);
const encodeImportResult = Schema.encodeUnknownEffect(ThreadHandoffImportResult);

const JSON_HEADERS = {
  "cache-control": "no-store",
  "content-type": "application/json",
  "x-content-type-options": "nosniff",
} as const;

const errorJson = (status: number, reason: ThreadHandoffError["reason"], message: string) =>
  HttpServerResponse.jsonUnsafe({ reason, message }, { status, headers: JSON_HEADERS });

const authenticateOperatePeer = Effect.fn("peerHandoff.authenticateOperatePeer")(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) {
    return yield* new ThreadHandoffError({
      reason: "refused",
      message: "Cross-origin browser requests are not allowed on peer handoff endpoints.",
    });
  }
  const serverAuth = yield* EnvironmentAuth;
  const session = yield* serverAuth.authenticateHttpRequest(request).pipe(
    Effect.mapError(
      () =>
        new ThreadHandoffError({
          reason: "refused",
          message: "Peer authentication is required.",
        }),
    ),
  );
  return yield* requirePeerSession("operate").pipe(
    Effect.provideService(EnvironmentAuthenticatedPrincipal, {
      ...session,
      scopes: new Set(session.scopes),
    }),
    Effect.mapError(
      () =>
        new ThreadHandoffError({
          reason: "refused",
          message: "A valid Operate peer link session is required.",
        }),
    ),
  );
});

const readJsonBody = <A, R>(
  decode: (raw: unknown) => Effect.Effect<A, unknown, R>,
): Effect.Effect<A, ThreadHandoffError, HttpServerRequest.HttpServerRequest | R> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const raw = yield* request.json.pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({
            reason: "refused",
            message: "Expected a JSON request body.",
            cause,
          }),
      ),
    );
    return yield* decode(raw).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({
            reason: "refused",
            message: "Invalid peer handoff request payload.",
            cause,
          }),
      ),
    );
  });

const handleHttpError = (error: ThreadHandoffError) =>
  Effect.succeed(
    errorJson(
      error.reason === "refused"
        ? 403
        : error.reason === "not_found"
          ? 404
          : error.reason === "project_required"
            ? 400
            : 500,
      error.reason,
      error.message,
    ),
  );

const listProjectsRoute = HttpRouter.add(
  "GET",
  PEER_HANDOFF_PROJECTS_PATH,
  Effect.gen(function* () {
    yield* authenticateOperatePeer();
    const projects = yield* ProjectService.ProjectService;
    const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const resolver = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
    const scratchRoot = yield* managedFolders.scratchRoot;
    const scratchResolved = Option.isSome(scratchRoot) ? nodePath.resolve(scratchRoot.value) : null;

    const snapshot = yield* projects.snapshot.pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({
            reason: "failed",
            message: "Could not read projects on this environment.",
            cause,
          }),
      ),
    );

    const summaries = yield* Effect.forEach(
      snapshot.projects.filter(
        (project) =>
          scratchResolved === null || nodePath.resolve(project.workspaceRoot) !== scratchResolved,
      ),
      (project) =>
        Effect.gen(function* () {
          const identity =
            project.repositoryIdentity ?? (yield* resolver.resolve(project.workspaceRoot));
          return {
            id: project.id,
            title: project.title,
            workspaceRoot: project.workspaceRoot,
            canonicalKey: identity?.canonicalKey ?? null,
          };
        }),
      { concurrency: 4 },
    );

    const body = yield* encodeProjects({ projects: summaries }).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({
            reason: "failed",
            message: "Could not encode project summaries.",
            cause,
          }),
      ),
    );
    return HttpServerResponse.jsonUnsafe(body, { status: 200, headers: JSON_HEADERS });
  }).pipe(Effect.catchTag("ThreadHandoffError", handleHttpError)),
);

const prepareUploadRoute = HttpRouter.add(
  "POST",
  PEER_HANDOFF_PREPARE_UPLOAD_PATH,
  Effect.gen(function* () {
    const session = yield* authenticateOperatePeer();
    const input = yield* readJsonBody(decodePrepareUpload);
    const uploadOwners = yield* PendingUploadOwners.PendingUploadOwners;
    const issued = yield* issueAttachmentUploadUrl({
      type: "file",
      name: input.name,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({
            reason: "failed",
            message: "Could not issue an upload URL for this handoff bundle.",
            cause,
          }),
      ),
    );
    yield* uploadOwners.record(issued.attachmentId, session.sessionId);
    const body = yield* encodePrepareUpload(issued).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({
            reason: "failed",
            message: "Could not encode upload ticket.",
            cause,
          }),
      ),
    );
    return HttpServerResponse.jsonUnsafe(body, { status: 200, headers: JSON_HEADERS });
  }).pipe(Effect.catchTag("ThreadHandoffError", handleHttpError)),
);

const discardUploadRoute = HttpRouter.add(
  "POST",
  PEER_HANDOFF_DISCARD_UPLOAD_PATH,
  Effect.gen(function* () {
    const session = yield* authenticateOperatePeer();
    const input = yield* readJsonBody(decodeDiscardUpload);
    const uploadOwners = yield* PendingUploadOwners.PendingUploadOwners;
    if (!uploadOwners.owns(input.attachmentId, session.sessionId)) {
      return yield* new ThreadHandoffError({
        reason: "refused",
        message: HandoffImport.UPLOAD_OWNER_REFUSAL,
      });
    }
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    yield* deletePendingAttachment(input.attachmentId).pipe(
      Effect.provideService(ServerConfig.ServerConfig, config),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.ignore,
    );
    yield* uploadOwners.forget(input.attachmentId);
    return HttpServerResponse.empty({ status: 204 });
  }).pipe(Effect.catchTag("ThreadHandoffError", handleHttpError)),
);

const importThreadRoute = HttpRouter.add(
  "POST",
  PEER_HANDOFF_IMPORT_PATH,
  Effect.gen(function* () {
    const session = yield* authenticateOperatePeer();
    const input = yield* readJsonBody(decodeImport);
    const handoffImport = yield* HandoffImport.HandoffImport;
    const projects = yield* ProjectService.ProjectService;
    const threadImport = yield* ThreadImportService.ThreadImportService;
    const ownership = yield* PeerThreadOwnership;

    const destination = yield* handoffImport.destination(input, session.sessionId);
    const projectOpt = yield* projects.getById(destination.projectId).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({
            reason: "failed",
            message: "Could not read destination project.",
            cause,
          }),
      ),
    );
    if (Option.isNone(projectOpt)) {
      return yield* new ThreadHandoffError({
        reason: "not_found",
        message: `Destination project ${destination.projectId} was not found on this environment.`,
      });
    }

    const serverAuth = yield* EnvironmentAuth;
    const sessionLabel = yield* serverAuth.listSessions().pipe(
      Effect.map(
        (sessions) =>
          sessions.find((entry) => entry.sessionId === session.sessionId)?.client.label ??
          "Linked environment",
      ),
      Effect.orElseSucceed(() => "Linked environment"),
    );

    // Tabs peer links currently expose two tiers ("read" | "operate") without a
    // distinct "full-access" tier, so moved threads land fenced with
    // approval-required until adopted locally.
    const fenced = true;
    const linkOrigin: ThreadLinkOrigin = {
      sessionId: session.sessionId,
      label: sessionLabel,
      access: "operate",
    };

    const workspace =
      destination.workspace ??
      (input.bundle !== undefined
        ? () =>
            handoffImport.applyBundle({
              projectId: destination.projectId,
              repoRoot: projectOpt.value.workspaceRoot,
              handoffId: input.source.handoffId,
              uploadOwner: session.sessionId,
              fenced,
              bundle: input.bundle!,
              ...(input.subagentBranches === undefined
                ? {}
                : { subagentBranches: input.subagentBranches }),
            })
        : undefined);

    const result = yield* threadImport
      .importThread({
        ...input,
        projectId: destination.projectId,
        runtimeMode: "approval-required",
        interactionMode: input.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
        linkOrigin,
        ...(workspace === undefined ? {} : { workspace }),
      })
      .pipe(
        Effect.mapError((error) =>
          error instanceof ThreadHandoffError
            ? error
            : new ThreadHandoffError({
                reason: error._tag === "ThreadImportProjectMismatchError" ? "refused" : "failed",
                message: error.message,
                cause: error,
              }),
        ),
      );

    yield* ownership.grant(session.sessionId, result.threadId).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({
            reason: "failed",
            message: "Could not grant linked-environment read access for the imported thread.",
            cause,
          }),
      ),
    );

    const body = yield* encodeImportResult(result).pipe(
      Effect.mapError(
        (cause) =>
          new ThreadHandoffError({
            reason: "failed",
            message: "Could not encode handoff import response.",
            cause,
          }),
      ),
    );
    return HttpServerResponse.jsonUnsafe(body, { status: 200, headers: JSON_HEADERS });
  }).pipe(Effect.catchTag("ThreadHandoffError", handleHttpError)),
);

export const layerRoutes = Layer.mergeAll(
  listProjectsRoute,
  prepareUploadRoute,
  discardUploadRoute,
  importThreadRoute,
);
