import { createHash } from "node:crypto";
import { ManagedPolicyDocument, type ManagedPolicySummary } from "@tabs/contracts";
import { HostProcessPlatform } from "@tabs/shared/hostProcess";
import { stableStringify } from "@tabs/shared/relaySigning";
import { formatSchemaError } from "@tabs/shared/schemaJson";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ProcessRunner } from "../processRunner.ts";
import { knownProviderDrivers, makeManagedProviderRules } from "./managedProviders.ts";
import { compileSettings, type ManagedSettings, unmanagedSettings } from "./managedSettings.ts";

export const macPreferencesPath = "/Library/Managed Preferences/com.tabs.app.plist";
const windowsSubkey = String.raw`SOFTWARE\Policies\Tabs`;
export const windowsPolicySource = `HKLM\\${windowsSubkey}`;

export function managedPolicyPath(platform: NodeJS.Platform): string | undefined {
  switch (platform) {
    case "darwin":
      return "/Library/Application Support/Tabs/policy.json";
    case "win32":
      return String.raw`C:\Program Files\Tabs\policy.json`;
    case "linux":
      return "/etc/tabs/policy.json";
    default:
      return undefined;
  }
}

export class ManagedPolicyError extends Schema.TaggedError<ManagedPolicyError>()(
  "ManagedPolicyError",
  { source: Schema.String, reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Cannot use managed policy at ${this.source}: ${this.reason}. An administrator must fix the policy before the server can start.`;
  }
}

interface Policy {
  readonly settings: ManagedSettings;
  readonly providers?: Exclude<
    ReturnType<typeof makeManagedProviderRules>,
    { readonly error: string }
  >;
  readonly summary?: ManagedPolicySummary;
  readonly installed?: {
    readonly source: string;
    readonly document: ManagedPolicyDocument;
    readonly fingerprint: string;
  };
}

// Production installs a machine policy layer. Existing isolated settings tests can use the
// unmanaged default or supply a compiled policy without accessing the host.
export const ManagedPolicy = Context.Reference<Policy>("tabs/policy/ManagedPolicy", {
  defaultValue: () => ({ settings: unmanagedSettings }),
});

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const decodeDocument = Schema.decodeUnknownEffect(ManagedPolicyDocument, {
  onExcessProperty: "error",
});

export const fromDocument = Effect.fnUntraced(function* (source: string, raw: unknown) {
  const document = yield* decodeDocument(raw).pipe(
    Effect.mapError(
      (cause) =>
        new ManagedPolicyError({
          source,
          reason: `invalid version 1 policy document (${formatSchemaError(Cause.fail(cause)).replace(/\s*\n\s*/g, " ")})`,
          cause,
        }),
    ),
  );
  const maxRuntimeMode = document.limits?.maxRuntimeMode;
  const limits = document.limits?.providers;
  const telemetry = document.limits?.telemetry;
  const allowedDrivers = limits?.allowedDrivers;
  const platform = yield* HostProcessPlatform;
  const providers = makeManagedProviderRules(limits, maxRuntimeMode, platform);
  if ("error" in providers) {
    return yield* new ManagedPolicyError({ source, reason: providers.error });
  }
  const hasProviderLocks = Object.keys(providers.lockedFields).length > 0;
  for (const driver of allowedDrivers ?? []) {
    if (!knownProviderDrivers.includes(driver)) {
      return yield* new ManagedPolicyError({
        source,
        reason: `"${driver}" in allowedDrivers is not a known provider driver`,
      });
    }
  }
  const compiled = compileSettings(document.settings ?? {}, maxRuntimeMode);
  if ("error" in compiled) {
    return yield* new ManagedPolicyError({ source, reason: compiled.error });
  }
  return {
    settings: compiled.settings,
    providers,
    installed: {
      source,
      document,
      fingerprint: createHash("sha256").update(stableStringify(document)).digest("hex"),
    },
    summary: {
      organization: document.organization,
      ...(document.supportUrl === undefined ? {} : { supportUrl: document.supportUrl }),
      lockedSettings: compiled.settings.lockedPaths,
      ...(maxRuntimeMode === undefined &&
      telemetry === undefined &&
      allowedDrivers === undefined &&
      !hasProviderLocks
        ? {}
        : {
            limits: {
              ...(maxRuntimeMode === undefined ? {} : { maxRuntimeMode }),
              ...(telemetry === undefined ? {} : { telemetry }),
              ...(allowedDrivers === undefined && !hasProviderLocks
                ? {}
                : {
                    providers: {
                      ...(allowedDrivers === undefined ? {} : { allowedDrivers }),
                      ...(hasProviderLocks ? { lockedInstanceFields: providers.lockedFields } : {}),
                    },
                  }),
            },
          }),
    },
  } satisfies Policy;
});

function parseJson(source: string, raw: string) {
  return decodeJson(raw).pipe(
    Effect.mapError(
      (cause) => new ManagedPolicyError({ source, reason: "expected valid JSON", cause }),
    ),
  );
}

const readFile = Effect.fnUntraced(function* (source: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs
    .readFileString(source)
    .pipe(
      Effect.catch((cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed(undefined)
          : Effect.fail(
              new ManagedPolicyError({ source, reason: "the file cannot be read", cause }),
            ),
      ),
    );
});

export const checkFile = Effect.fnUntraced(function* (source: string) {
  const raw = yield* readFile(source);
  if (raw === undefined) {
    return yield* new ManagedPolicyError({ source, reason: "the file does not exist" });
  }
  return yield* fromDocument(source, yield* parseJson(source, raw));
});

const runReader = Effect.fnUntraced(function* (
  source: string,
  command: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
) {
  const processRunner = yield* ProcessRunner;
  const output = yield* processRunner
    .run({ command, args, timeout: "10 seconds", env })
    .pipe(
      Effect.mapError(
        (cause) => new ManagedPolicyError({ source, reason: "the native reader failed", cause }),
      ),
    );
  if (output.code !== 0 || output.timedOut || output.stdoutInvalidUtf8 || output.stdoutTruncated) {
    return yield* new ManagedPolicyError({ source, reason: "the native reader failed" });
  }
  return output.stdout;
});

const record = Schema.Record(Schema.String, Schema.Unknown);
const decodeRecord = Schema.decodeUnknownOption(record);
const decodeForced = Schema.decodeUnknownOption(
  Schema.Struct({
    Forced: Schema.Tuple([Schema.Struct({ mcx_preference_settings: Schema.Unknown })]),
  }),
  { onExcessProperty: "error" },
);

function withoutProfileMetadata(value: unknown): unknown {
  const decoded = decodeRecord(value);
  if (decoded._tag === "None") return value;
  const { PayloadUUID: _uuid, _manualProfile: _manual, ...policy } = decoded.value;
  return policy;
}

const readMacPolicy = Effect.fnUntraced(function* () {
  const source = macPreferencesPath;
  if ((yield* readFile(source)) === undefined) return undefined;
  const json = yield* runReader(source, "/usr/bin/plutil", ["-convert", "json", "-o", "-", source]);
  const preferences = withoutProfileMetadata(yield* parseJson(source, json));
  const forced = decodeForced(preferences);
  const raw =
    forced._tag === "Some"
      ? withoutProfileMetadata(forced.value.Forced[0].mcx_preference_settings)
      : preferences;
  return { source, raw };
});

const windowsPowerShellDirectory = String.raw`C:\Windows\System32\WindowsPowerShell\v1.0`;
// .NET's registry API distinguishes a missing key from access denied and selects the
// machine-wide 64-bit view. No parsing of localized reg.exe output is needed.
const registryReader = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$root = [Microsoft.Win32.RegistryKey]::OpenBaseKey('LocalMachine', 'Registry64')
$key = $root.OpenSubKey('${windowsSubkey}')
if ($null -eq $key) {
  [Console]::WriteLine('null')
  exit 0
}
$values = @(
  foreach ($name in $key.GetValueNames()) {
    $kind = $key.GetValueKind($name).ToString()
    $data = if ($kind -eq 'String' -or $kind -eq 'DWord') { $key.GetValue($name) } else { $null }
    @{ name = $name; kind = $kind; data = $data }
  }
)
$subkeys = @(
  foreach ($name in $key.GetSubKeyNames()) {
    $child = $key.OpenSubKey($name)
    if ($null -eq $child) { throw "Could not open registry subkey" }
    if ($child.ValueCount -gt 0 -or $child.SubKeyCount -gt 0) {
      if ($name -ieq 'AllowedDrivers' -and $child.SubKeyCount -eq 0) {
        $driverValues = @(
          foreach ($driver in $child.GetValueNames()) {
            $kind = $child.GetValueKind($driver).ToString()
            $data = if ($kind -eq 'DWord') { $child.GetValue($driver) } else { $null }
            @{ name = $driver; kind = $kind; data = $data }
          }
        )
        @{ name = $name; values = $driverValues }
      } else { $name }
    }
  }
)
Microsoft.PowerShell.Utility\ConvertTo-Json -Compress -Depth 6 -InputObject @{
  values = $values; subkeys = $subkeys
}
`;
const registryValue = Schema.Struct({
  name: Schema.String,
  kind: Schema.String,
  data: Schema.Union([Schema.Null, Schema.String, Schema.Number]),
});
const decodeRegistry = Schema.decodeUnknownEffect(
  Schema.NullOr(
    Schema.Struct({
      values: Schema.Array(registryValue),
      subkeys: Schema.Array(
        Schema.Union([
          Schema.String,
          Schema.Struct({ name: Schema.String, values: Schema.Array(registryValue) }),
        ]),
      ),
    }),
  ),
);

const isDwordBoolean = (value: typeof registryValue.Type) =>
  value.kind === "DWord" && (value.data === 0 || value.data === 1);

const readWindowsPolicy = Effect.fnUntraced(function* () {
  const source = windowsPolicySource;
  const json = yield* runReader(
    source,
    `${windowsPowerShellDirectory}\\powershell.exe`,
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(registryReader, "utf16le").toString("base64"),
    ],
    { PSModulePath: `${windowsPowerShellDirectory}\\Modules` },
  );
  const key = yield* decodeRegistry(yield* parseJson(source, json)).pipe(
    Effect.mapError(
      (cause) =>
        new ManagedPolicyError({ source, reason: "invalid registry reader response", cause }),
    ),
  );
  if (key === null) return undefined;

  const refuse = (reason: string) => new ManagedPolicyError({ source, reason });
  const values = new Map(key.values.map((value) => [value.name.toLowerCase(), value]));
  const whole = values.get("policy");
  if (whole !== undefined && (values.size !== 1 || key.subkeys.length > 0)) {
    return yield* refuse("it holds both a Policy value and Group Policy settings");
  }
  const fields: Record<string, unknown> = { schemaVersion: 1 };
  const limits: Record<string, unknown> = {};
  const providers: Record<string, unknown> = {};
  const group = values.get("alloweddrivers");
  if (group !== undefined && !isDwordBoolean(group)) {
    return yield* refuse("AllowedDrivers must be a REG_DWORD of 0 or 1");
  }
  const allowedDrivers: string[] = [];
  for (const subkey of key.subkeys) {
    if (typeof subkey === "string" || subkey.name.toLowerCase() !== "alloweddrivers") {
      return yield* refuse(
        `unsupported Group Policy subkey "${typeof subkey === "string" ? subkey : subkey.name}"`,
      );
    }
    for (const value of subkey.values) {
      const driver = knownProviderDrivers.find(
        (name) => name.toLowerCase() === value.name.toLowerCase(),
      );
      if (driver === undefined || !isDwordBoolean(value)) {
        return yield* refuse(
          `AllowedDrivers\\${value.name} must name a known driver with a REG_DWORD of 0 or 1`,
        );
      }
      if (value.data === 1) allowedDrivers.push(driver);
    }
  }
  if (group?.data !== 0 && (group?.data === 1 || key.subkeys.length > 0)) {
    providers.allowedDrivers = allowedDrivers;
  }
  for (const [name, value] of values) {
    if (name === "alloweddrivers") continue;
    if (name === "telemetry") {
      if (!isDwordBoolean(value)) return yield* refuse("Telemetry must be a REG_DWORD of 0 or 1");
      limits.telemetry = value.data === 1;
      continue;
    }
    if (
      ![
        "policy",
        "organization",
        "supporturl",
        "settings",
        "maxruntimemode",
        "providerinstances",
      ].includes(name)
    ) {
      return yield* refuse(`unsupported Group Policy value "${value.name}"`);
    }
    if (value.kind !== "String" || typeof value.data !== "string") {
      return yield* refuse(`"${value.name}" must be a REG_SZ string`);
    }
    if (name === "policy") return { source, raw: yield* parseJson(source, value.data) };
    if (name === "organization") fields.organization = value.data;
    if (name === "maxruntimemode") limits.maxRuntimeMode = value.data;
    if (name === "supporturl" && value.data !== "") fields.supportUrl = value.data;
    if (name === "settings" && value.data !== "")
      fields.settings = yield* parseJson(source, value.data);
    if (name === "providerinstances" && value.data !== "") {
      providers.instances = yield* parseJson(source, value.data);
    }
  }
  if (Object.keys(providers).length > 0) limits.providers = providers;
  if (Object.keys(limits).length > 0) fields.limits = limits;
  return Object.keys(fields).length === 1 ? undefined : { source, raw: fields };
});

export const load = Effect.gen(function* () {
  const platform = yield* HostProcessPlatform;
  const path = managedPolicyPath(platform);
  if (path === undefined) return ManagedPolicy.defaultValue();

  const native =
    platform === "darwin"
      ? yield* readMacPolicy()
      : platform === "win32"
        ? yield* readWindowsPolicy()
        : undefined;
  const file = yield* readFile(path);
  if (native !== undefined && file !== undefined) {
    return yield* new ManagedPolicyError({
      source: native.source,
      reason: `a policy file also exists at ${path}; deploy exactly one source`,
    });
  }
  if (native !== undefined) return yield* fromDocument(native.source, native.raw);
  if (file !== undefined) return yield* fromDocument(path, yield* parseJson(path, file));
  return ManagedPolicy.defaultValue();
});

export const layer = Layer.effect(ManagedPolicy, load);
