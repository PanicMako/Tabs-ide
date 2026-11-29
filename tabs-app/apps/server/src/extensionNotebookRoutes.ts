/**
 * Internal routes behind `tabsExtension.notebook.*`. The desktop host calls them after it has
 * checked the extension's `agent-notebook` capability, its per-project grant, its profile and that
 * the view is still the active one. Same transport rules as `extensionBrokerRoutes.ts`: loopback
 * only, the per-launch backend token, and a project that always comes from the host (the
 * extension never names one).
 *
 * Everything an extension can reach is scoped here too: Relay reads and writes are limited to the
 * active project plus the personal (project-less) items, and a delegated task starts a new thread
 * in that project through `delegateRelayTask`.
 */
import { ModelSelection, RelayNotebookApplyInput, type ProjectId } from "@tabs/contracts";
import {
  curateExtensionModels,
  EXTENSION_NOTEBOOK_PATHS,
  relayOpsScopeViolation,
  scopeRelaySnapshot,
} from "@tabs/shared/extensionNotebook";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { HttpRouter } from "effect/unstable/http";

import { brokerJson as json, readBrokerRequest } from "./extensionBrokerRoutes.ts";
import { ProjectionSnapshotQuery } from "./orchestration-v2/ProjectionSnapshotQuery.ts";
import * as ProviderRegistry from "./provider/ProviderRegistry.ts";
import { delegateRelayTask } from "./relayNotebook/RelayDelegate.ts";
import { RelayNotebookService } from "./relayNotebook/RelayNotebookService.ts";
import * as ServerSettings from "./serverSettings.ts";

/** 100 ops, each with a body of up to 20,000 characters, with room for the envelope. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const decodeApply = Schema.decodeUnknownEffect(RelayNotebookApplyInput);
const decodeModel = Schema.decodeUnknownEffect(ModelSelection);

const bad = (message: string) => json(400, { error: message });

export const handleExtensionNotebookRequest = Effect.gen(function* () {
  const parsed = yield* readBrokerRequest(MAX_BODY_BYTES);
  if ("response" in parsed) return parsed.response;
  const { input, path } = parsed;
  const projectId = parsed.projectId as ProjectId;

  const snapshot = yield* (yield* ProjectionSnapshotQuery).getSnapshot();
  const project = snapshot.projects.find(
    (candidate) => candidate.id === projectId && candidate.deletedAt === null,
  );
  if (!project) return json(404, { error: "Project not found." });

  const relay = yield* RelayNotebookService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;

  if (path === EXTENSION_NOTEBOOK_PATHS.list) {
    return yield* relay.snapshot.pipe(
      Effect.map((notebook) => json(200, scopeRelaySnapshot(notebook, projectId))),
      Effect.catch(() => Effect.succeed(bad("The notebook is unavailable."))),
    );
  }

  if (path === EXTENSION_NOTEBOOK_PATHS.apply) {
    const request = yield* decodeApply({ ops: input.ops }).pipe(Effect.option);
    if (request._tag === "None") return bad("Invalid notebook changes.");
    const { ops } = request.value;
    return yield* Effect.gen(function* () {
      const notebook = yield* relay.snapshot;
      const violation = relayOpsScopeViolation(ops, notebook.items, projectId);
      if (violation !== null) return bad(violation);
      const applied = yield* relay.apply(ops, {
        author: "user",
        defaultProjectId: projectId,
        threadId: null,
      });
      return json(200, { applied });
    }).pipe(
      Effect.catch((error) =>
        Effect.succeed(bad(error instanceof Error ? error.message : "The change failed.")),
      ),
    );
  }

  if (path === EXTENSION_NOTEBOOK_PATHS.models) {
    const [available, current] = yield* Effect.all([
      providers.getProviders,
      settings.getSettings.pipe(Effect.orElseSucceed(() => null)),
    ]);
    return json(200, curateExtensionModels(available, current?.defaultModelSelection ?? null));
  }

  if (path === EXTENSION_NOTEBOOK_PATHS.delegate) {
    let requested: ModelSelection | null = null;
    if (input.model !== undefined && input.model !== null) {
      const decoded = yield* decodeModel(input.model).pipe(Effect.option);
      if (decoded._tag === "None") return bad("Invalid model.");
      requested = decoded.value;
    }
    return yield* delegateRelayTask({ project, text: input.text, modelSelection: requested }).pipe(
      Effect.map((result) => json(200, { threadId: result.threadId })),
      Effect.catch((error) => Effect.succeed(bad(error.message))),
    );
  }

  return json(404, { error: "Not found." });
}).pipe(Effect.orElseSucceed(() => json(500, { error: "Extension notebook failed." })));

export const layer = HttpRouter.add(
  "POST",
  "/internal/extension-notebook/*",
  handleExtensionNotebookRequest,
);
