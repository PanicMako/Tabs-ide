import type {
  EnvironmentId,
  ModelSelection,
  ProviderInstanceId,
  ProviderRuntimeModeLimit,
  RuntimeMode,
} from "@tabs/contracts";

/** A mixed batch has no single account whose permissions can describe the whole send. */
export function runtimeModeTarget(
  environmentId: EnvironmentId | undefined,
  instanceId: ProviderInstanceId | undefined,
  cwd: string | null,
  batch?: ReadonlyArray<Pick<ModelSelection, "instanceId">>,
) {
  if (!instanceId || !cwd?.trim() || batch?.some((item) => item.instanceId !== instanceId))
    return null;
  return {
    environmentId,
    input: { instanceId, cwd },
    key: ["server", "runtime-mode-limits", environmentId ?? null, instanceId, cwd] as const,
  };
}

/** A preference stays stored if a folder temporarily restricts it. Match the server fallback. */
export function effectiveRuntimeMode(
  preferred: RuntimeMode,
  limits: ReadonlyArray<ProviderRuntimeModeLimit>,
): RuntimeMode {
  const limited = (mode: RuntimeMode) => limits.some((limit) => limit.mode === mode);
  if (!limited(preferred)) return preferred;
  return preferred === "full-access" && !limited("auto") ? "auto" : "approval-required";
}
