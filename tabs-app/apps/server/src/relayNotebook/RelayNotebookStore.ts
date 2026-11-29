import { type RelayItem, RelayNotebookError } from "@tabs/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/unstable/sql/SqlClient";

type Fail = RelayNotebookError;

export class RelayNotebookStore extends Context.Service<
  RelayNotebookStore,
  {
    /** Every stored item. The notebook is small: done items age out after 30 days. */
    readonly list: Effect.Effect<ReadonlyArray<RelayItem>, Fail>;
    /** Insert or fully replace. */
    readonly put: (item: RelayItem) => Effect.Effect<void, Fail>;
    readonly remove: (id: RelayItem["id"]) => Effect.Effect<void, Fail>;
    /** Drops done items completed before `cutoff`. */
    readonly pruneDone: (cutoff: string) => Effect.Effect<void, Fail>;
  }
>()("tabs/relayNotebook/RelayNotebookStore") {}

interface ItemRow {
  readonly item_id: string;
  readonly project_id: string | null;
  readonly kind: string;
  readonly title: string;
  readonly body: string;
  readonly status: string;
  readonly pinned: number;
  readonly tags_json: string;
  readonly due_at: string | null;
  readonly fired_at: string | null;
  readonly external_key: string | null;
  readonly url: string | null;
  readonly author: string;
  readonly thread_id: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly completed_at: string | null;
}

const parseTags = (json: string): string[] => {
  try {
    const value = JSON.parse(json);
    return Array.isArray(value) ? value.filter((tag) => typeof tag === "string") : [];
  } catch {
    return [];
  }
};

export const relayItemFromRow = (row: ItemRow): RelayItem =>
  ({
    id: row.item_id,
    projectId: row.project_id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    status: row.status,
    pinned: row.pinned !== 0,
    tags: parseTags(row.tags_json),
    dueAt: row.due_at,
    firedAt: row.fired_at,
    externalKey: row.external_key,
    url: row.url,
    author: row.author,
    threadId: row.thread_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  }) as unknown as RelayItem;

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const guard =
    (message: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, Fail, R> =>
      effect.pipe(Effect.mapError((cause) => new RelayNotebookError({ message, cause })));

  return RelayNotebookStore.of({
    list: sql<ItemRow>`SELECT * FROM relay_items ORDER BY created_at DESC, rowid DESC`.pipe(
      guard("Could not read Relay."),
      Effect.map((rows) => rows.map(relayItemFromRow)),
    ),
    put: (item) =>
      sql`
        INSERT INTO relay_items (
          item_id, project_id, kind, title, body, status, pinned, tags_json, due_at, fired_at,
          external_key, url, author, thread_id, created_at, updated_at, completed_at
        ) VALUES (
          ${item.id}, ${item.projectId}, ${item.kind}, ${item.title}, ${item.body}, ${item.status},
          ${item.pinned ? 1 : 0}, ${JSON.stringify(item.tags)}, ${item.dueAt}, ${item.firedAt},
          ${item.externalKey}, ${item.url}, ${item.author}, ${item.threadId}, ${item.createdAt},
          ${item.updatedAt}, ${item.completedAt}
        )
        ON CONFLICT (item_id) DO UPDATE SET
          project_id = excluded.project_id,
          kind = excluded.kind,
          title = excluded.title,
          body = excluded.body,
          status = excluded.status,
          pinned = excluded.pinned,
          tags_json = excluded.tags_json,
          due_at = excluded.due_at,
          fired_at = excluded.fired_at,
          external_key = excluded.external_key,
          url = excluded.url,
          author = excluded.author,
          thread_id = excluded.thread_id,
          updated_at = excluded.updated_at,
          completed_at = excluded.completed_at
      `.pipe(guard("Could not save to Relay."), Effect.asVoid),
    remove: (id) =>
      sql`DELETE FROM relay_items WHERE item_id = ${id}`.pipe(
        guard("Could not delete from Relay."),
        Effect.asVoid,
      ),
    pruneDone: (cutoff) =>
      sql`DELETE FROM relay_items WHERE status = 'done' AND completed_at < ${cutoff}`.pipe(
        guard("Could not tidy Relay."),
        Effect.asVoid,
      ),
  });
});

export const layer = Layer.effect(RelayNotebookStore, make);
