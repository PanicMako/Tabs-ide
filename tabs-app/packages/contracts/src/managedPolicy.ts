import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderDriverKind } from "./providerInstance.ts";
import { RuntimeMode } from "./providerPolicy.ts";

const ManagedPolicyLimits = Schema.Struct({
  maxRuntimeMode: Schema.optionalKey(RuntimeMode),
  providers: Schema.optionalKey(
    Schema.Struct({
      allowedDrivers: Schema.optionalKey(Schema.NonEmptyArray(ProviderDriverKind)),
    }),
  ),
});

export const ManagedPolicySetting = Schema.Struct({
  value: Schema.Unknown,
  locked: Schema.Boolean,
});
export type ManagedPolicySetting = typeof ManagedPolicySetting.Type;

/** Version 1 settings policy. Unknown fields are rejected by the machine reader. */
export const ManagedPolicyDocument = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  organization: TrimmedNonEmptyString,
  supportUrl: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^https?:\/\/[^\s]+$/i))),
  settings: Schema.optionalKey(Schema.Record(Schema.String, ManagedPolicySetting)),
  limits: Schema.optionalKey(ManagedPolicyLimits),
});
export type ManagedPolicyDocument = typeof ManagedPolicyDocument.Type;

/** Client-visible metadata. Policy values are exposed through effective settings. */
export const ManagedPolicySummary = Schema.Struct({
  organization: TrimmedNonEmptyString,
  supportUrl: Schema.optionalKey(Schema.String),
  lockedSettings: Schema.Array(Schema.String),
  limits: Schema.optionalKey(ManagedPolicyLimits),
});
export type ManagedPolicySummary = typeof ManagedPolicySummary.Type;
