/**
 * Starts an agent thread for a task someone handed to Relay. One implementation behind both
 * entrances: the `relayNotebook.delegate` WS RPC (Quick Actions) and the extension bridge routes.
 * Goes through the same `ThreadLaunchService` that Teammates and scheduled tasks use.
 */
import {
  CommandId,
  MessageId,
  type ModelSelection,
  type ProjectId,
  RelayNotebookError,
  type ThreadId,
} from "@tabs/contracts";
import { EXTENSION_NOTEBOOK_MAX_TEXT, relayDelegateTitle } from "@tabs/shared/extensionNotebook";
import { RELAY_AGENT_NOTE } from "@tabs/shared/relayCommand";
import * as Effect from "effect/Effect";

import { ProjectionSnapshotQuery } from "../orchestration-v2/ProjectionSnapshotQuery.ts";
import { randomUuidV4 } from "../orchestration-v2/RandomUuid.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";

const fail = (message: string) => new RelayNotebookError({ message });

export interface RelayDelegateInput {
  readonly project: {
    readonly id: ProjectId;
    readonly defaultModelSelection: ModelSelection | null;
  };
  readonly text: unknown;
  /** Left out, the server default and then the project's default model are used. */
  readonly modelSelection?: ModelSelection | null | undefined;
}

/** The live project with this id, or a Relay error the caller can show. */
export const findRelayProject = (projectId: ProjectId) =>
  Effect.gen(function* () {
    const snapshot = yield* (yield* ProjectionSnapshotQuery).getSnapshot();
    const project = snapshot.projects.find(
      (candidate) => candidate.id === projectId && candidate.deletedAt === null,
    );
    return project ?? (yield* fail("Project not found."));
  }).pipe(
    Effect.catch((error) =>
      error instanceof RelayNotebookError
        ? Effect.fail(error)
        : Effect.fail(fail("Project not found.")),
    ),
  );

/** Starts a thread in the project with the task text and the Relay note. Returns its id. */
export const delegateRelayTask = (input: RelayDelegateInput) =>
  Effect.gen(function* () {
    const { text, project } = input;
    if (
      typeof text !== "string" ||
      text.trim().length === 0 ||
      text.length > EXTENSION_NOTEBOOK_MAX_TEXT
    ) {
      return yield* fail(`Task text must be 1 to ${EXTENSION_NOTEBOOK_MAX_TEXT} characters.`);
    }
    const requested = input.modelSelection ?? null;
    const settings = yield* ServerSettings.ServerSettingsService;
    const providers = yield* ProviderRegistry.ProviderRegistry;
    const current = yield* settings.getSettings.pipe(
      Effect.mapError(() => fail("Settings are unavailable.")),
    );
    const available = yield* providers.getProviders.pipe(
      Effect.mapError(() => fail("Providers are unavailable.")),
    );
    if (
      requested !== null &&
      !available.some(
        (provider) => provider.instanceId === requested.instanceId && provider.enabled,
      )
    ) {
      return yield* fail("That model is not available.");
    }
    const modelSelection =
      requested ?? current.defaultModelSelection ?? project.defaultModelSelection ?? null;
    if (modelSelection === null) return yield* fail("Pick a default model in Tabs settings first.");
    const uuid = yield* randomUuidV4;
    const launcher = yield* ThreadLaunchService.ThreadLaunchService;
    const result = yield* launcher
      .launch({
        commandId: CommandId.make(`extension-notebook:${uuid}`),
        projectId: project.id,
        title: relayDelegateTitle(text),
        modelSelection,
        runtimeMode: current.defaultRuntimeMode,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: {
          messageId: MessageId.make(`extension-notebook:${uuid}:message`),
          text: `${text}\n\n${RELAY_AGENT_NOTE}`,
          attachments: [],
        },
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(Effect.mapError(() => fail("Could not start the agent task.")));
    return { threadId: result.threadId as ThreadId };
  });
