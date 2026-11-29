import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@tabs/shared/nodeSqliteClient";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import migration from "../persistence/Migrations/063_DurableWorkflows.ts";
import { WorkflowAgents } from "./WorkflowAgents.ts";
import * as WorkflowEngine from "./WorkflowEngine.ts";
import * as WorkflowRuntime from "./WorkflowRuntime.ts";
import { Workflows } from "./Workflows.ts";

const source = `const { workflow, step, ask } = T3;
export default workflow("review", { version: 1, payload: Schema.Number, returns: Schema.Number },
  Effect.fn(function* (input) {
    const prepared = yield* step("prepare", { returns: Schema.Number }, Effect.succeed(input + 1));
    const response = yield* ask("approval", { title: "Publish?", choices: ["Yes", "No"] });
    return Option.isSome(response) && response.value.choice === "Yes" ? prepared : 0;
  }),
);
`;

it.effect(
  "saves a definition and resumes its waiting run after the workflow runtime restarts",
  () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "tabs-workflows-" });
      const database = NodeSqliteClient.layer({ filename: path.join(home, "state.sqlite") });
      yield* migration.pipe(Effect.provide(database));
      const advanceClock = Effect.forever(TestClock.adjust("1 second"));

      const runtime = WorkflowRuntime.make(
        Effect.succeed((definitions) =>
          WorkflowEngine.layer(definitions).pipe(Layer.provide(Layer.mock(WorkflowAgents)({}))),
        ),
        path.join(home, "workflows"),
        Effect.succeed(true),
      );
      const runId = yield* Effect.raceFirst(
        Effect.scoped(
          Effect.gen(function* () {
            const services = yield* runtime;
            const definitions = Context.get(services, WorkflowRuntime.WorkflowDefinitions);
            const workflows = Context.get(services, Workflows);
            const invalid = yield* definitions.save("broken.ts", "export default [");
            assert.isFalse(invalid.changed);
            const saved = yield* definitions.save("review.ts", source);
            assert.deepEqual(saved.problems, []);
            assert.isTrue(saved.changed);

            const { runId } = yield* workflows.start("review", 41, { idempotencyKey: "review-1" });
            yield* workflows.waitFor(runId, (run) => run.status === "waiting");
            assert.deepEqual(
              (yield* workflows.questions).map(({ name }) => name),
              ["approval"],
            );
            const { steps } = yield* workflows.get(runId);
            const prepare = steps.find((step) => step.name === "prepare");
            assert.equal(prepare?.result, 42);
            assert.equal(prepare?.attempts, 1);
            return runId;
          }),
        ).pipe(Effect.provide(database)),
        advanceClock,
      );

      yield* Effect.raceFirst(
        Effect.scoped(
          Effect.gen(function* () {
            const workflows = Context.get(yield* runtime, Workflows);
            const duplicate = yield* workflows.start("review", 99, { idempotencyKey: "review-1" });
            assert.equal(duplicate.runId, runId);
            yield* workflows.answer(
              runId,
              "approval",
              { choice: "Yes" },
              { label: "Tabs", sessionId: "test" },
            );
            const finished = yield* workflows.waitFor(runId, (run) => run.endedAt !== null);
            assert.equal(finished.status, "completed");
            assert.equal(finished.result, 42);
            const { steps } = yield* workflows.get(runId);
            assert.equal(steps.find((step) => step.name === "prepare")?.attempts, 1);
            assert.deepEqual(yield* workflows.questions, []);
          }),
        ).pipe(Effect.provide(database)),
        advanceClock,
      );
    }).pipe(Effect.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
);
