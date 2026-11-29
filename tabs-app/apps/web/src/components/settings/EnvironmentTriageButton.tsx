import type { EnvironmentId } from "@tabs/contracts";

import { Button } from "~/components/ui/button";
import { useStartEnvironmentTriage, useTriageEnvironment } from "~/hooks/useStartEnvironmentTriage";
import { useT } from "~/i18n/I18nProvider";

import { SettingsRow } from "./SettingsLayout";

export function EnvironmentTriageButton({
  environmentId,
}: { readonly environmentId?: string } = {}) {
  const t = useT();
  const environment = useTriageEnvironment(environmentId ?? null);
  if (!environment) return null;
  const action = (
    <TriageAction
      key={environment.environmentId}
      environmentId={environment.environmentId}
      label={environment.label}
    />
  );
  return environmentId === undefined ? (
    <SettingsRow
      title={t("Environment triage")}
      description={t("Open a troubleshooting draft for the primary environment.")}
      control={action}
    />
  ) : (
    action
  );
}

function TriageAction({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const t = useT();
  const { busy, start } = useStartEnvironmentTriage();

  return (
    <>
      <Button
        size="xs"
        variant="outline"
        aria-label={t("Start triage for {environment}", { environment: label })}
        aria-disabled={busy}
        aria-busy={busy}
        onClick={() => void start(environmentId)}
      >
        {t("Start triage")}
      </Button>
      <span role="status" className="sr-only">
        {busy ? t("Preparing triage…") : ""}
      </span>
    </>
  );
}
