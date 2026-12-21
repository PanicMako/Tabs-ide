import {
  CLIENT_CAPABILITIES_QUERY_PARAM,
  HTTP_USAGE_LIMIT_SOURCES_CAPABILITY,
  PROVIDER_SECRET_REDACTED,
  type ServerSettings,
  type UsageLimitSourceSnapshots,
} from "@tabs/contracts";

/** An older client rejects the entire settings document on an unknown source kind or a reference. */
export function usageSourceProtocol(url: URL) {
  const modern =
    url.searchParams
      .get(CLIENT_CAPABILITIES_QUERY_PARAM)
      ?.split(",")
      .includes(HTTP_USAGE_LIMIT_SOURCES_CAPABILITY) === true;
  return {
    modern,
    snapshots: (sources: UsageLimitSourceSnapshots) =>
      modern ? sources : sources.filter((source) => source.kind === "cliproxy"),
    settings(redacted: ServerSettings): ServerSettings {
      if (modern || !Object.keys(redacted.usageLimitSources).length) return redacted;
      return {
        ...redacted,
        usageLimitSources: Object.fromEntries(
          Object.entries(redacted.usageLimitSources)
            .filter(([, source]) => source.kind === "cliproxy")
            .map(([id, source]) => [
              id,
              typeof source.managementKey === "string"
                ? source
                : { ...source, managementKey: PROVIDER_SECRET_REDACTED },
            ]),
        ),
      };
    },
  };
}
