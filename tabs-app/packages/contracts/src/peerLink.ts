import * as Schema from "effect/Schema";

import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PEER_LINKS_PATH = "/api/links";
export const PEER_LINK_NAMES_PATH = "/api/links/names";
export const PEER_LINK_INVITE_PATH = "/api/links/invite";
export const PEER_LINK_UNLINK_PATH = "/api/links/unlink";

export const PEER_LINK_SESSION_PATH = "/api/links/session";
export const PEER_LINK_SESSION_END_PATH = "/api/links/session/end";

export const PeerLinkAccess = Schema.Literals(["read", "operate"]);
export type PeerLinkAccess = typeof PeerLinkAccess.Type;

export const PeerLink = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
  urls: Schema.NonEmptyArray(TrimmedNonEmptyString),
  access: PeerLinkAccess,
  linkedAt: Schema.DateTimeUtc,
  expiresAt: Schema.DateTimeUtc,
});
export type PeerLink = typeof PeerLink.Type;

export const PeerLinkStatus = Schema.Literals(["reachable", "unreachable", "expired", "revoked"]);
export type PeerLinkStatus = typeof PeerLinkStatus.Type;

export const PeerLinkSummary = Schema.Struct({
  ...PeerLink.fields,
  status: PeerLinkStatus,
});
export type PeerLinkSummary = typeof PeerLinkSummary.Type;

export const PeerLinkList = Schema.Struct({
  links: Schema.Array(PeerLinkSummary),
  canManage: Schema.Boolean,
});

export const PeerLinkName = Schema.Struct({
  environmentId: PeerLink.fields.environmentId,
  label: PeerLink.fields.label,
});

export const PeerLinkInviteInput = Schema.Struct({
  access: PeerLinkAccess,
});

export const PeerLinkInvite = Schema.Struct({
  credential: TrimmedNonEmptyString,
  expiresAt: Schema.DateTimeUtc,
});
export type PeerLinkInvite = typeof PeerLinkInvite.Type;

export const PeerLinkCreateInput = Schema.Struct({
  url: TrimmedNonEmptyString,
  alternateUrls: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  pairingCode: Schema.RedactedFromValue(TrimmedNonEmptyString),
  access: PeerLinkAccess,
  expectedEnvironmentId: Schema.optionalKey(EnvironmentId),
});
export type PeerLinkCreateInput = typeof PeerLinkCreateInput.Type;

export const PeerLinkRemoveInput = Schema.Struct({ environmentId: EnvironmentId });

export const PeerLinkRemoveResult = Schema.Struct({
  removed: Schema.Boolean,
  endedThere: Schema.Boolean,
});

export const PeerLinkSession = Schema.Struct({
  environmentId: EnvironmentId,
  access: PeerLinkAccess,
  expiresAt: Schema.DateTimeUtc,
});
export type PeerLinkSession = typeof PeerLinkSession.Type;

export class PeerLinkError extends Schema.TaggedError<PeerLinkError>()(
  "PeerLinkError",
  {
    reason: Schema.Literals([
      "invalid_address",
      "unreachable",
      "incompatible",
      "wrong_environment",
      "self",
      "pairing_rejected",
      "expired",
      "revoked",
      "unknown_link",
      "storage",
      "disabled",
    ]),
    message: Schema.String,
  },
  { httpApiStatus: 400 },
) {}
