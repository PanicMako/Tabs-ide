import { type IssueEvent, type IssueReaction, type IssueReactionContent } from "@tabs/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const OptionalText = Schema.optionalKey(Schema.NullOr(Schema.String));
const Identity = Schema.Struct({ displayName: OptionalText, uniqueName: OptionalText });
const IdentityOrText = Schema.NullOr(Schema.Union([Identity, Schema.String]));
const decodeIdentity = Schema.decodeUnknownOption(IdentityOrText);
const FieldChange = Schema.Struct({
  oldValue: Schema.optionalKey(Schema.Unknown),
  newValue: Schema.optionalKey(Schema.Unknown),
});
const IssueUpdate = Schema.Struct({
  id: Schema.Int,
  revisedDate: OptionalText,
  revisedBy: Schema.optionalKey(Schema.NullOr(Identity)),
  fields: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, FieldChange))),
});
export const AzureDevOpsIssueUpdates = Schema.Struct({ value: Schema.Array(IssueUpdate) });

export const azureDevOpsCommentReaction = {
  "thumbs-up": "like",
  "thumbs-down": "dislike",
  laugh: "smile",
  hooray: "hooray",
  confused: "confused",
  heart: "heart",
} as const satisfies Partial<Record<IssueReactionContent, string>>;

const contentByReaction = new Map<string, IssueReactionContent>(
  Object.entries(azureDevOpsCommentReaction).map(([content, type]) => [
    type,
    content as keyof typeof azureDevOpsCommentReaction,
  ]),
);

export const AzureDevOpsCommentReactions = Schema.Array(
  Schema.Struct({
    type: Schema.String,
    count: Schema.Int,
    isCurrentUserEngaged: Schema.optionalKey(Schema.Boolean),
  }),
);

export function azureDevOpsCommentReactions(
  reactions: typeof AzureDevOpsCommentReactions.Type,
): IssueReaction[] {
  return reactions.flatMap((reaction) => {
    const content = contentByReaction.get(reaction.type.toLowerCase());
    return content && reaction.count > 0
      ? [
          {
            content,
            count: reaction.count,
            actors: [],
            viewerHasReacted: reaction.isCurrentUserEngaged ?? false,
          },
        ]
      : [];
  });
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() || null : null);

function identity(value: unknown): string | null {
  const parsed = decodeIdentity(value);
  if (Option.isNone(parsed)) return null;
  const person = parsed.value;
  return typeof person === "string"
    ? text(person)
    : (text(person?.displayName) ?? text(person?.uniqueName));
}

export function azureDevOpsIssueTags(value: unknown): string[] {
  return [
    ...new Set(
      text(value)
        ?.split(";")
        .map((tag) => tag.trim())
        .filter(Boolean),
    ),
  ];
}

export function azureDevOpsIssueEvents(
  updates: readonly (typeof IssueUpdate.Type)[],
  closed: ReadonlySet<string>,
): IssueEvent[] {
  return updates.flatMap((update) => {
    const fields = update.fields;
    if (update.id <= 1 || !fields) return [];
    // revisedDate is when a revision was superseded, or year 9999 for the current revision.
    const revised = text(update.revisedDate);
    const createdAt =
      text(fields["System.ChangedDate"]?.newValue) ??
      (revised?.startsWith("9999-") ? null : revised);
    if (
      !createdAt ||
      !/^\d{4}-\d{2}-\d{2}T/.test(createdAt) ||
      !Number.isFinite(Date.parse(createdAt))
    )
      return [];

    const events: IssueEvent[] = [];
    const actor = identity(update.revisedBy);
    const add = (kind: IssueEvent["kind"], detail: string | null) =>
      events.push({
        id: `update-${update.id}-${kind}-${events.length}`,
        kind,
        actor,
        createdAt,
        detail,
      });
    const state = fields["System.State"];
    const beforeState = text(state?.oldValue);
    const afterState = text(state?.newValue);
    if (beforeState && afterState && beforeState !== afterState) {
      const wasClosed = closed.has(beforeState.toLowerCase());
      const nowClosed = closed.has(afterState.toLowerCase());
      add(
        wasClosed === nowClosed ? "state-changed" : nowClosed ? "closed" : "reopened",
        afterState,
      );
    }
    const title = fields["System.Title"];
    const beforeTitle = text(title?.oldValue);
    const afterTitle = text(title?.newValue);
    if (beforeTitle && afterTitle && beforeTitle !== afterTitle) add("renamed", afterTitle);
    const tags = fields["System.Tags"];
    const beforeTags = new Set(azureDevOpsIssueTags(tags?.oldValue));
    const afterTags = new Set(azureDevOpsIssueTags(tags?.newValue));
    for (const tag of beforeTags) if (!afterTags.has(tag)) add("unlabeled", tag);
    for (const tag of afterTags) if (!beforeTags.has(tag)) add("labeled", tag);
    const assignee = fields["System.AssignedTo"];
    const beforeAssignee = identity(assignee?.oldValue);
    const afterAssignee = identity(assignee?.newValue);
    if (beforeAssignee !== afterAssignee) {
      if (beforeAssignee) add("unassigned", beforeAssignee);
      if (afterAssignee) add("assigned", afterAssignee);
    }
    return events;
  });
}
