import { useRouter } from "@tanstack/react-router";
import { useRef, useState, useSyncExternalStore } from "react";

import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import {
  connectedEnvironmentApi,
  environmentConfig,
  getPrimaryEnvironmentId,
  onEnvironmentApiRegistryEvent,
} from "~/connection/environmentApiRegistry";
import { startEnvironmentTriage } from "~/connection/environmentTriage";
import { isElectron } from "~/env";
import { writeClipboardTextWithNativeFallback } from "~/hooks/useCopyToClipboard";
import { useHandleNewThread } from "~/hooks/useHandleNewThread";
import { useT } from "~/i18n/I18nProvider";
import { closeSettingsLayer, useSettingsLayerStore } from "~/lib/settingsLayerStore";

import { SettingsRow } from "./SettingsLayout";

const TRIAGE_COMMAND = "tabs triage";

export function EnvironmentTriageButton({
  environmentId,
}: { readonly environmentId?: string } = {}) {
  const t = useT();
  const supportedEnvironment = useSyncExternalStore(
    onEnvironmentApiRegistryEvent,
    () => {
      if (!isElectron) return null;
      const target = environmentId ?? getPrimaryEnvironmentId();
      const config = target === null ? null : environmentConfig(target);
      return config?.canPrepareTriage && config.scratchWorkspaceRoot ? config.environment : null;
    },
    () => null,
  );
  if (!supportedEnvironment) return null;
  const action = (
    <TriageAction key={supportedEnvironment.environmentId} environment={supportedEnvironment} />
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
  environment,
}: {
  readonly environment: NonNullable<ReturnType<typeof environmentConfig>>["environment"];
}) {
  const { environmentId, label } = environment;
  const t = useT();
  const router = useRouter();
  const { handleNewThread } = useHandleNewThread();
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);

  const start = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const api = connectedEnvironmentApi(environmentId);
    const location = router.state.location.href;
    const settingsLayer = useSettingsLayerStore.getState();
    const stillViewing = () => {
      const currentLayer = useSettingsLayerStore.getState();
      return (
        router.state.location.href === location &&
        currentLayer.open === settingsLayer.open &&
        currentLayer.section === settingsLayer.section
      );
    };
    try {
      if (!api) throw new Error("Triage connection is unavailable.");
      await startEnvironmentTriage({
        api,
        environmentId,
        stillViewing,
        connected: () =>
          connectedEnvironmentApi(environmentId) === api &&
          environmentConfig(environmentId)?.canPrepareTriage === true,
        openDraft: async (targetEnvironmentId, projectId, prompt) => {
          const draft = await handleNewThread(projectId, {
            environmentId: targetEnvironmentId,
            envMode: "local",
            initialPrompt: prompt,
          });
          if (draft === null) throw new Error("Triage draft is unavailable.");
          if (settingsLayer.open) closeSettingsLayer();
        },
      });
    } catch {
      if (!stillViewing()) return;
      toastManager.add({
        type: "error",
        title: t("Could not start triage"),
        description: t("If the Tabs CLI is installed on that machine, run {command} there.", {
          command: TRIAGE_COMMAND,
        }),
        actionProps: {
          children: t("Copy command"),
          onClick: () =>
            void writeClipboardTextWithNativeFallback(TRIAGE_COMMAND).catch(() => {
              toastManager.add({ type: "error", title: t("Could not copy command") });
            }),
        },
      });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        size="xs"
        variant="outline"
        aria-label={t("Start triage for {environment}", { environment: label })}
        aria-disabled={busy}
        aria-busy={busy}
        onClick={() => void start()}
      >
        {t("Start triage")}
      </Button>
      <span role="status" className="sr-only">
        {busy ? t("Preparing triage…") : ""}
      </span>
    </>
  );
}
