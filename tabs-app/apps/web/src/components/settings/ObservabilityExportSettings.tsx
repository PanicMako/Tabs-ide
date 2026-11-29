import type { OtlpEndpointCheckResult } from "@tabs/contracts";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useDebouncedSettingField, useSettings, useUpdateSettings } from "~/hooks/useSettings";
import { ensureNativeApi } from "~/nativeApi";
import { SettingsRow, SettingsSection } from "./SettingsLayout";
import { OTLP_SIGNALS, otlpUrlProblem } from "./observabilityExport.logic";

function CollectorEndpointRow({ entry }: { entry: (typeof OTLP_SIGNALS)[number] }) {
  const saved = useSettings((settings) => settings.observability?.[entry.key] ?? "");
  const { updateSettings } = useUpdateSettings();
  const field = useDebouncedSettingField({
    value: saved,
    onPersist: (value) =>
      otlpUrlProblem(value)
        ? Promise.resolve(false)
        : updateSettings({ observability: { [entry.key]: value.trim() } }),
  });
  const [check, setCheck] = useState<{
    url: string;
    pending: boolean;
    result?: OtlpEndpointCheckResult;
  }>();
  const url = field.value.trim();
  const problem = otlpUrlProblem(url);
  const current = check?.url === url ? check : undefined;
  const result = current?.result;
  let status = "";
  if (current?.pending) status = "Checking collector…";
  else if (current && !result) status = "Could not start the connection check.";
  else if (result?._tag === "Accepted")
    status = `Collector accepted the request in ${result.latencyMs} ms.`;
  else if (result?._tag === "Rejected") status = `Collector returned HTTP ${result.status}.`;
  else if (result?._tag === "Unreachable") {
    status = result.timedOut ? "The connection check timed out." : "Could not reach the collector.";
  }

  return (
    <SettingsRow
      title={entry.title}
      description={problem ?? ""}
      status={<span role="status">{status}</span>}
      control={
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="w-full sm:w-72"
            aria-label={`${entry.title} endpoint`}
            aria-invalid={problem !== null}
            placeholder={entry.placeholder}
            value={field.value}
            onChange={(event) => field.onChange(event.target.value)}
            onBlur={field.onBlur}
            onKeyDown={field.onKeyDown}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label={`Check ${entry.title.toLowerCase()} endpoint`}
            disabled={!url || problem !== null || current?.pending}
            onClick={() => {
              const request = { url, pending: true };
              setCheck(request);
              void Promise.resolve()
                .then(() =>
                  ensureNativeApi().server.checkOtlpEndpoint({ signal: entry.signal, url }),
                )
                .then(
                  (result) =>
                    setCheck((latest) =>
                      latest === request ? { url, pending: false, result } : latest,
                    ),
                  () =>
                    setCheck((latest) => (latest === request ? { url, pending: false } : latest)),
                );
            }}
          >
            Check
          </Button>
        </div>
      }
    />
  );
}

/**
 * Where the server sends its traces, metrics and logs. The server reads these
 * when it starts, and an address set in its environment wins.
 */
export function ObservabilityExportSettings() {
  return (
    <SettingsSection
      title="Export to a collector"
      description="Send what Tabs records to an OpenTelemetry collector over HTTP. Leave a field empty to keep that signal local. Restart Tabs after changing an address."
    >
      {OTLP_SIGNALS.map((entry) => (
        <CollectorEndpointRow key={entry.key} entry={entry} />
      ))}
    </SettingsSection>
  );
}
