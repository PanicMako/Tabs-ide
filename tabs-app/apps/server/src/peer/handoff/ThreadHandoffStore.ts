import {
  type EnvironmentId,
  type ProjectId,
  type ThreadHandoffLiveSnapshot,
  ThreadHandoffRequestRecord,
  ThreadHandoffState,
  ThreadId,
  ThreadLinkOrigin,
  TurnItemId,
} from "@tabs/contracts";
import * as KeyedLock from "@tabs/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/unstable/sql/SqlClient";

export class ThreadHandoffStoreError extends Schema.TaggedError<ThreadHandoffStoreError>()(
  "ThreadHandoffStoreError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Thread handoff store failed during ${this.operation}.`;
  }
}

export class ThreadHandoffTransitionConflictError extends Schema.TaggedError<ThreadHandoffTransitionConflictError>()(
  "ThreadHandoffTransitionConflictError",
  {
    threadId: ThreadId,
    expected: Schema.NullOr(Schema.Literals(["pending", "departing", "departed", "failed"])),
    actual: Schema.NullOr(Schema.Literals(["pending", "departing", "departed", "failed"])),
  },
) {
  override get message(): string {
    return this.actual === null
      ? "This thread is not being moved."
      : `This thread's move is ${this.actual}, not ${this.expected ?? "absent"}.`;
  }
}

export interface ImportedThreadHandoffMetadata {
  readonly linkOrigin?: ThreadLinkOrigin | undefined;
  readonly movedSubagentBranches?: ReadonlyArray<string> | undefined;
}

export interface ThreadHandoffStoreShape {
  readonly getHandoff: (
    threadId: ThreadId,
  ) => Effect.Effect<ThreadHandoffState | null, ThreadHandoffStoreError>;
  readonly listPendingOrDepartingThreadIds: () => Effect.Effect<
    ReadonlyArray<ThreadId>,
    ThreadHandoffStoreError
  >;
  readonly compareAndSetHandoff: (input: {
    readonly threadId: ThreadId;
    readonly expected: ThreadHandoffState["state"] | null;
    readonly handoff: ThreadHandoffState | null;
    readonly acceptRequestId?: TurnItemId | undefined;
  }) => Effect.Effect<void, ThreadHandoffStoreError | ThreadHandoffTransitionConflictError>;
  readonly listRequests: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ThreadHandoffRequestRecord>, ThreadHandoffStoreError>;
  readonly upsertRequest: (
    record: ThreadHandoffRequestRecord,
  ) => Effect.Effect<void, ThreadHandoffStoreError>;
  readonly markRequestsFailedForHandoff: (input: {
    readonly threadId: ThreadId;
    readonly handoffId: string;
    readonly failure: string;
  }) => Effect.Effect<void, ThreadHandoffStoreError>;
  readonly getImportedMetadata: (
    threadId: ThreadId,
  ) => Effect.Effect<ImportedThreadHandoffMetadata | null, ThreadHandoffStoreError>;
  readonly setImportedMetadata: (
    threadId: ThreadId,
    metadata: ImportedThreadHandoffMetadata,
  ) => Effect.Effect<void, ThreadHandoffStoreError>;
  readonly adoptLinkOrigin: (threadId: ThreadId) => Effect.Effect<boolean, ThreadHandoffStoreError>;
  readonly getSnapshot: (
    threadId: ThreadId,
  ) => Effect.Effect<ThreadHandoffLiveSnapshot, ThreadHandoffStoreError>;
  readonly subscribe: (
    threadId: ThreadId,
  ) => Stream.Stream<ThreadHandoffLiveSnapshot, ThreadHandoffStoreError>;
}

export class ThreadHandoffStore extends Context.Service<
  ThreadHandoffStore,
  ThreadHandoffStoreShape
>()("tabs/peer/handoff/ThreadHandoffStore") {}

const decodeHandoff = Schema.decodeUnknownEffect(Schema.fromJsonString(ThreadHandoffState));
const encodeHandoff = Schema.encodeEffect(Schema.fromJsonString(ThreadHandoffState));
const decodeRequest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    ThreadHandoffRequestRecord.mapFields((fields) => ({
      ...fields,
      createdAt: Schema.DateTimeUtcFromString,
      updatedAt: Schema.DateTimeUtcFromString,
    })),
  ),
);
const encodeRequest = Schema.encodeEffect(
  Schema.fromJsonString(
    ThreadHandoffRequestRecord.mapFields((fields) => ({
      ...fields,
      createdAt: Schema.DateTimeUtcFromString,
      updatedAt: Schema.DateTimeUtcFromString,
    })),
  ),
);
const decodeLinkOrigin = Schema.decodeUnknownEffect(Schema.fromJsonString(ThreadLinkOrigin));
const encodeLinkOrigin = Schema.encodeEffect(Schema.fromJsonString(ThreadLinkOrigin));
const decodeBranches = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const encodeBranches = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));

const storeError = (operation: string) => (cause: unknown) =>
  new ThreadHandoffStoreError({ operation, cause });

function applyAcceptToRequest(
  request: ThreadHandoffRequestRecord,
  handoff: ThreadHandoffState,
  now: DateTime.Utc,
): ThreadHandoffRequestRecord {
  return {
    ...request,
    handoffStatus: "accepted",
    acceptedEnvironmentId: handoff.environmentId,
    acceptedLabel: handoff.label,
    acceptedHandoffId: handoff.handoffId,
    updatedAt: now,
  };
}

const makeSnapshotStream = (deps: {
  readonly pubsub: PubSub.PubSub<ThreadHandoffLiveSnapshot>;
  readonly getHandoff: (
    threadId: ThreadId,
  ) => Effect.Effect<ThreadHandoffState | null, ThreadHandoffStoreError>;
  readonly listRequests: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<ThreadHandoffRequestRecord>, ThreadHandoffStoreError>;
  readonly getImportedMetadata: (
    threadId: ThreadId,
  ) => Effect.Effect<ImportedThreadHandoffMetadata | null, ThreadHandoffStoreError>;
}) => {
  const getSnapshot = (
    threadId: ThreadId,
  ): Effect.Effect<ThreadHandoffLiveSnapshot, ThreadHandoffStoreError> =>
    Effect.all({
      handoff: deps.getHandoff(threadId),
      requests: deps.listRequests(threadId),
      metadata: deps.getImportedMetadata(threadId),
    }).pipe(
      Effect.map(({ handoff, requests, metadata }) => ({
        threadId,
        handoff,
        linkOrigin: metadata?.linkOrigin ?? null,
        requests,
      })),
    );
  const notify = (threadId: ThreadId) =>
    getSnapshot(threadId).pipe(
      Effect.flatMap((snapshot) => PubSub.publish(deps.pubsub, snapshot)),
      Effect.ignore,
    );
  const subscribe = (
    threadId: ThreadId,
  ): Stream.Stream<ThreadHandoffLiveSnapshot, ThreadHandoffStoreError> =>
    Stream.concat(
      Stream.fromEffect(getSnapshot(threadId)),
      Stream.fromPubSub(deps.pubsub).pipe(Stream.filter((item) => item.threadId === threadId)),
    );
  return { getSnapshot, notify, subscribe };
};

export const layerMemory: Layer.Layer<ThreadHandoffStore> = Layer.effect(
  ThreadHandoffStore,
  Effect.gen(function* () {
    const locks = yield* KeyedLock.make<ThreadId>();
    const pubsub = yield* PubSub.unbounded<ThreadHandoffLiveSnapshot>();
    const handoffs = new Map<ThreadId, ThreadHandoffState>();
    const requests = new Map<TurnItemId, ThreadHandoffRequestRecord>();
    const metadata = new Map<ThreadId, ImportedThreadHandoffMetadata>();
    const getHandoffMem = (threadId: ThreadId) => Effect.sync(() => handoffs.get(threadId) ?? null);
    const listRequestsMem = (threadId: ThreadId) =>
      Effect.sync(() =>
        [...requests.values()]
          .filter((req) => req.threadId === threadId)
          .toSorted(
            (left, right) => left.createdAt.epochMilliseconds - right.createdAt.epochMilliseconds,
          ),
      );
    const getImportedMem = (threadId: ThreadId) =>
      Effect.sync(() => metadata.get(threadId) ?? null);
    const notifier = makeSnapshotStream({
      pubsub,
      getHandoff: getHandoffMem,
      listRequests: listRequestsMem,
      getImportedMetadata: getImportedMem,
    });

    return ThreadHandoffStore.of({
      getHandoff: getHandoffMem,
      listPendingOrDepartingThreadIds: () =>
        Effect.sync(() =>
          [...handoffs.entries()]
            .filter(([, value]) => value.state === "pending" || value.state === "departing")
            .map(([threadId]) => threadId),
        ),
      compareAndSetHandoff: ({ threadId, expected, handoff, acceptRequestId }) =>
        locks
          .withLock(
            threadId,
            Effect.gen(function* () {
              const current = handoffs.get(threadId) ?? null;
              const actual = current?.state ?? null;
              if (actual !== expected) {
                return yield* new ThreadHandoffTransitionConflictError({
                  threadId,
                  expected,
                  actual,
                });
              }
              const now = yield* DateTime.now;
              if (acceptRequestId !== undefined) {
                if (handoff?.state !== "pending" && handoff?.state !== "departing") {
                  return yield* new ThreadHandoffStoreError({
                    operation: "compareAndSetHandoff",
                    cause: "A move request can only be accepted when starting a move.",
                  });
                }
                const req = requests.get(acceptRequestId);
                if (
                  req === undefined ||
                  req.threadId !== threadId ||
                  req.handoffStatus !== "pending"
                ) {
                  return yield* new ThreadHandoffStoreError({
                    operation: "compareAndSetHandoff",
                    cause: "This request to move the thread was already answered.",
                  });
                }
                requests.set(acceptRequestId, applyAcceptToRequest(req, handoff, now));
              }
              if (handoff?.state === "failed") {
                for (const [id, req] of requests) {
                  if (
                    req.threadId === threadId &&
                    req.handoffStatus === "accepted" &&
                    req.acceptedHandoffId === handoff.handoffId &&
                    req.failure === undefined
                  ) {
                    requests.set(id, { ...req, failure: handoff.lastError, updatedAt: now });
                  }
                }
              }
              if (handoff === null) handoffs.delete(threadId);
              else handoffs.set(threadId, handoff);
            }),
          )
          .pipe(Effect.tap(() => notifier.notify(threadId))),
      listRequests: listRequestsMem,
      upsertRequest: (record) =>
        locks
          .withLock(
            record.threadId,
            Effect.sync(() => {
              const existing = requests.get(record.id);
              if (existing !== undefined && existing.handoffStatus !== "pending") {
                return;
              }
              requests.set(record.id, record);
            }),
          )
          .pipe(Effect.tap(() => notifier.notify(record.threadId))),
      markRequestsFailedForHandoff: ({ threadId, handoffId, failure }) =>
        locks
          .withLock(
            threadId,
            Effect.gen(function* () {
              const now = yield* DateTime.now;
              for (const [id, req] of requests) {
                if (
                  req.threadId === threadId &&
                  req.handoffStatus === "accepted" &&
                  req.acceptedHandoffId === handoffId &&
                  req.failure === undefined
                ) {
                  requests.set(id, { ...req, failure, updatedAt: now });
                }
              }
            }),
          )
          .pipe(Effect.tap(() => notifier.notify(threadId))),
      getImportedMetadata: getImportedMem,
      setImportedMetadata: (threadId, value) =>
        locks
          .withLock(
            threadId,
            Effect.sync(() => {
              metadata.set(threadId, value);
            }),
          )
          .pipe(Effect.tap(() => notifier.notify(threadId))),
      adoptLinkOrigin: (threadId) =>
        locks
          .withLock(
            threadId,
            Effect.sync(() => {
              const current = metadata.get(threadId);
              if (current?.linkOrigin === undefined || current.linkOrigin.adopted === true) {
                return false;
              }
              metadata.set(threadId, {
                ...current,
                linkOrigin: { ...current.linkOrigin, adopted: true },
              });
              return true;
            }),
          )
          .pipe(Effect.tap((adopted) => (adopted ? notifier.notify(threadId) : Effect.void))),
      getSnapshot: notifier.getSnapshot,
      subscribe: notifier.subscribe,
    });
  }),
);

export const layer: Layer.Layer<ThreadHandoffStore, ThreadHandoffStoreError, SqlClient.SqlClient> =
  Layer.effect(
    ThreadHandoffStore,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const locks = yield* KeyedLock.make<ThreadId>();
      const pubsub = yield* PubSub.unbounded<ThreadHandoffLiveSnapshot>();

      // Ensure tables exist even before migration 077 is registered in Migrations.ts.
      yield* sql`
        CREATE TABLE IF NOT EXISTS thread_handoff_state (
          thread_id TEXT PRIMARY KEY,
          state TEXT NOT NULL,
          handoff_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `.pipe(Effect.mapError(storeError("init")));
      yield* sql`
        CREATE INDEX IF NOT EXISTS thread_handoff_pending_idx
        ON thread_handoff_state (updated_at, thread_id)
        WHERE state IN ('pending', 'departing')
      `.pipe(Effect.mapError(storeError("init")));
      yield* sql`
        CREATE TABLE IF NOT EXISTS thread_handoff_requests (
          turn_item_id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL,
          run_id TEXT,
          node_id TEXT,
          handoff_status TEXT NOT NULL,
          request_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `.pipe(Effect.mapError(storeError("init")));
      yield* sql`
        CREATE INDEX IF NOT EXISTS thread_handoff_requests_thread_idx
        ON thread_handoff_requests (thread_id, created_at)
      `.pipe(Effect.mapError(storeError("init")));
      yield* sql`
        CREATE TABLE IF NOT EXISTS thread_handoff_imported_metadata (
          thread_id TEXT PRIMARY KEY,
          link_origin_json TEXT,
          moved_subagent_branches_json TEXT,
          updated_at TEXT NOT NULL
        )
      `.pipe(Effect.mapError(storeError("init")));

      const readHandoff = (threadId: ThreadId) =>
        sql<{ readonly handoff_json: string }>`
          SELECT handoff_json FROM thread_handoff_state WHERE thread_id = ${threadId}
        `.pipe(
          Effect.flatMap((rows) =>
            rows[0] === undefined ? Effect.succeed(null) : decodeHandoff(rows[0].handoff_json),
          ),
          Effect.mapError(storeError("getHandoff")),
        );

      const listRequestsFor = (threadId: ThreadId) =>
        sql<{ readonly request_json: string }>`
          SELECT request_json
          FROM thread_handoff_requests
          WHERE thread_id = ${threadId}
          ORDER BY created_at ASC
        `.pipe(
          Effect.flatMap((rows) => Effect.forEach(rows, (row) => decodeRequest(row.request_json))),
          Effect.mapError(storeError("listRequests")),
        );

      const writeRequestRow = (record: ThreadHandoffRequestRecord) =>
        Effect.gen(function* () {
          const json = yield* encodeRequest(record);
          const createdAt = DateTime.formatIso(record.createdAt);
          const updatedAt = DateTime.formatIso(record.updatedAt);
          yield* sql`
            INSERT INTO thread_handoff_requests (
              turn_item_id, thread_id, run_id, node_id, handoff_status, request_json, created_at, updated_at
            )
            VALUES (
              ${record.id}, ${record.threadId}, ${record.runId}, ${record.nodeId},
              ${record.handoffStatus}, ${json}, ${createdAt}, ${updatedAt}
            )
            ON CONFLICT (turn_item_id) DO UPDATE SET
              handoff_status = excluded.handoff_status,
              request_json = excluded.request_json,
              updated_at = excluded.updated_at
          `;
        }).pipe(Effect.mapError(storeError("upsertRequest")));

      const readImported = (threadId: ThreadId) =>
        sql<{
          readonly link_origin_json: string | null;
          readonly moved_subagent_branches_json: string | null;
        }>`
          SELECT link_origin_json, moved_subagent_branches_json
          FROM thread_handoff_imported_metadata
          WHERE thread_id = ${threadId}
        `.pipe(
          Effect.flatMap((rows) => {
            const row = rows[0];
            if (row === undefined) return Effect.succeed(null);
            return Effect.all({
              linkOrigin:
                row.link_origin_json === null
                  ? Effect.succeed(undefined)
                  : decodeLinkOrigin(row.link_origin_json),
              movedSubagentBranches:
                row.moved_subagent_branches_json === null
                  ? Effect.succeed(undefined)
                  : decodeBranches(row.moved_subagent_branches_json),
            });
          }),
          Effect.mapError(storeError("getImportedMetadata")),
        );

      const notifier = makeSnapshotStream({
        pubsub,
        getHandoff: readHandoff,
        listRequests: listRequestsFor,
        getImportedMetadata: readImported,
      });

      return ThreadHandoffStore.of({
        getHandoff: readHandoff,
        listPendingOrDepartingThreadIds: () =>
          sql<{ readonly thread_id: string }>`
            SELECT thread_id
            FROM thread_handoff_state
            WHERE state IN ('pending', 'departing')
            ORDER BY updated_at ASC, thread_id ASC
          `.pipe(
            Effect.map((rows) => rows.map((row) => ThreadId.makeUnsafe(row.thread_id))),
            Effect.mapError(storeError("listPendingOrDepartingThreadIds")),
          ),
        compareAndSetHandoff: ({ threadId, expected, handoff, acceptRequestId }) =>
          locks
            .withLock(
              threadId,
              sql
                .withTransaction(
                  Effect.gen(function* () {
                    const current = yield* readHandoff(threadId);
                    const actual = current?.state ?? null;
                    if (actual !== expected) {
                      return yield* new ThreadHandoffTransitionConflictError({
                        threadId,
                        expected,
                        actual,
                      });
                    }
                    const now = yield* DateTime.now;
                    const nowIso = DateTime.formatIso(now);
                    if (acceptRequestId !== undefined) {
                      if (handoff?.state !== "pending" && handoff?.state !== "departing") {
                        return yield* new ThreadHandoffStoreError({
                          operation: "compareAndSetHandoff",
                          cause: "A move request can only be accepted when starting a move.",
                        });
                      }
                      const existingRequests = yield* listRequestsFor(threadId);
                      const req = existingRequests.find((item) => item.id === acceptRequestId);
                      if (req === undefined || req.handoffStatus !== "pending") {
                        return yield* new ThreadHandoffStoreError({
                          operation: "compareAndSetHandoff",
                          cause: "This request to move the thread was already answered.",
                        });
                      }
                      yield* writeRequestRow(applyAcceptToRequest(req, handoff, now));
                    }
                    if (handoff?.state === "failed") {
                      const existingRequests = yield* listRequestsFor(threadId);
                      for (const req of existingRequests) {
                        if (
                          req.handoffStatus === "accepted" &&
                          req.acceptedHandoffId === handoff.handoffId &&
                          req.failure === undefined
                        ) {
                          yield* writeRequestRow({
                            ...req,
                            failure: handoff.lastError,
                            updatedAt: now,
                          });
                        }
                      }
                    }
                    if (handoff === null) {
                      yield* sql`DELETE FROM thread_handoff_state WHERE thread_id = ${threadId}`;
                    } else {
                      const json = yield* encodeHandoff(handoff).pipe(
                        Effect.mapError(storeError("compareAndSetHandoff")),
                      );
                      yield* sql`
                        INSERT INTO thread_handoff_state (thread_id, state, handoff_json, updated_at)
                        VALUES (${threadId}, ${handoff.state}, ${json}, ${nowIso})
                        ON CONFLICT (thread_id) DO UPDATE SET
                          state = excluded.state,
                          handoff_json = excluded.handoff_json,
                          updated_at = excluded.updated_at
                      `;
                    }
                  }),
                )
                .pipe(
                  Effect.catchTag("SqlError", (cause) =>
                    Effect.fail(storeError("compareAndSetHandoff")(cause)),
                  ),
                ),
            )
            .pipe(Effect.tap(() => notifier.notify(threadId))),
        listRequests: listRequestsFor,
        upsertRequest: (record) =>
          locks
            .withLock(
              record.threadId,
              Effect.gen(function* () {
                const existing = (yield* listRequestsFor(record.threadId)).find(
                  (item) => item.id === record.id,
                );
                if (existing !== undefined && existing.handoffStatus !== "pending") return;
                yield* writeRequestRow(record);
              }),
            )
            .pipe(Effect.tap(() => notifier.notify(record.threadId))),
        markRequestsFailedForHandoff: ({ threadId, handoffId, failure }) =>
          locks
            .withLock(
              threadId,
              Effect.gen(function* () {
                const now = yield* DateTime.now;
                const existing = yield* listRequestsFor(threadId);
                for (const req of existing) {
                  if (
                    req.handoffStatus === "accepted" &&
                    req.acceptedHandoffId === handoffId &&
                    req.failure === undefined
                  ) {
                    yield* writeRequestRow({ ...req, failure, updatedAt: now });
                  }
                }
              }),
            )
            .pipe(Effect.tap(() => notifier.notify(threadId))),
        getImportedMetadata: readImported,
        setImportedMetadata: (threadId, value) =>
          locks
            .withLock(
              threadId,
              Effect.gen(function* () {
                const nowIso = DateTime.formatIso(yield* DateTime.now);
                const linkOriginJson =
                  value.linkOrigin === undefined
                    ? null
                    : yield* encodeLinkOrigin(value.linkOrigin).pipe(
                        Effect.mapError(storeError("setImportedMetadata")),
                      );
                const branchesJson =
                  value.movedSubagentBranches === undefined
                    ? null
                    : yield* encodeBranches(value.movedSubagentBranches).pipe(
                        Effect.mapError(storeError("setImportedMetadata")),
                      );
                yield* sql`
                  INSERT INTO thread_handoff_imported_metadata (
                    thread_id, link_origin_json, moved_subagent_branches_json, updated_at
                  )
                  VALUES (${threadId}, ${linkOriginJson}, ${branchesJson}, ${nowIso})
                  ON CONFLICT (thread_id) DO UPDATE SET
                    link_origin_json = excluded.link_origin_json,
                    moved_subagent_branches_json = excluded.moved_subagent_branches_json,
                    updated_at = excluded.updated_at
                `.pipe(Effect.mapError(storeError("setImportedMetadata")));
              }),
            )
            .pipe(Effect.tap(() => notifier.notify(threadId))),
        adoptLinkOrigin: (threadId) =>
          locks
            .withLock(
              threadId,
              Effect.gen(function* () {
                const current = yield* readImported(threadId);
                if (current?.linkOrigin === undefined || current.linkOrigin.adopted === true) {
                  return false;
                }
                const nowIso = DateTime.formatIso(yield* DateTime.now);
                const adoptedJson = yield* encodeLinkOrigin({
                  ...current.linkOrigin,
                  adopted: true,
                }).pipe(Effect.mapError(storeError("adoptLinkOrigin")));
                yield* sql`
                  UPDATE thread_handoff_imported_metadata
                  SET link_origin_json = ${adoptedJson}, updated_at = ${nowIso}
                  WHERE thread_id = ${threadId}
                `.pipe(Effect.mapError(storeError("adoptLinkOrigin")));
                return true;
              }),
            )
            .pipe(Effect.tap((adopted) => (adopted ? notifier.notify(threadId) : Effect.void))),
        getSnapshot: notifier.getSnapshot,
        subscribe: notifier.subscribe,
      });
    }),
  );

export type { EnvironmentId, ProjectId };
