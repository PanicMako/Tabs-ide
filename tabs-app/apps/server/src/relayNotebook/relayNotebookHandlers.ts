import { RelayNotebookRpcGroup } from "@tabs/contracts";
import * as Effect from "effect/Effect";

import { delegateRelayTask, findRelayProject } from "./RelayDelegate.ts";
import { RelayNotebookService } from "./RelayNotebookService.ts";

/** WebSocket handlers for the `relayNotebook.*` RPCs. People write as `user`. */
export const makeRelayNotebookHandlers = Effect.gen(function* () {
  const relay = yield* RelayNotebookService;
  return RelayNotebookRpcGroup.of({
    "relayNotebook.list": () => relay.snapshot,
    "relayNotebook.subscribe": () => relay.subscribe,
    "relayNotebook.apply": (input) =>
      relay
        .apply(input.ops, { author: "user", defaultProjectId: null, threadId: null })
        .pipe(Effect.map((applied) => ({ applied }))),
    "relayNotebook.delegate": (input) =>
      findRelayProject(input.projectId).pipe(
        Effect.flatMap((project) =>
          delegateRelayTask({
            project,
            text: input.text,
            modelSelection: input.modelSelection ?? null,
          }),
        ),
      ),
  });
});
