import { useRouter } from "@tanstack/react-router";
import { useState, useSyncExternalStore } from "react";
import type { EnvironmentId } from "@tabs/contracts";

import { toastManager } from "~/components/ui/toast";
import {
  connectedEnvironmentApi,
  connectedEnvironmentIds,
  environmentConfig,
  getPrimaryEnvironmentId,
  onEnvironmentApiRegistryEvent,
} from "~/connection/environmentApiRegistry";
import { pickTriageEnvironment, startEnvironmentTriage } from "~/connection/environmentTriage";
import { isElectron } from "~/env";
import { useT } from "~/i18n/I18nProvider";
import { closeSettingsLayer, useSettingsLayerStore } from "~/lib/settingsLayerStore";

import { writeClipboardTextWithNativeFallback } from "./useCopyToClipboard";
import { useHandleNewThread } from "./useHandleNewThread";

const TRIAGE_COMMAND = "tabs triage";
const pending = new Set<EnvironmentId>();

function triageEnvironment(environmentId: string) {
  const config = environmentConfig(environmentId);
  return config?.canPrepareTriage && config.scratchWorkspaceRoot ? config.environment : null;
}

export function useTriageEnvironment(environmentId: string | null, fallbackToConnected = false) {
  return useSyncExternalStore(
    onEnvironmentApiRegistryEvent,
    () => {
      if (!isElectron) return null;
      const target = pickTriageEnvironment({
        onScreen: environmentId,
        primary: getPrimaryEnvironmentId(),
        connected: fallbackToConnected ? connectedEnvironmentIds() : [],
        supportsTriage: (id) => triageEnvironment(id) !== null,
      });
      return target === null ? null : triageEnvironment(target);
    },
    () => null,
  );
}

export function useStartEnvironmentTriage(showPendingToast = false) {
  const t = useT();
  const router = useRouter();
  const { handleNewThread } = useHandleNewThread();
  const [busy, setBusy] = useState(false);

  const start = async (environmentId: EnvironmentId) => {
    if (pending.has(environmentId)) return;
    pending.add(environmentId);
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
    let pendingToastId: ReturnType<typeof toastManager.add> | undefined;
    const pendingTimer = showPendingToast
      ? setTimeout(() => {
          if (stillViewing()) {
            pendingToastId = toastManager.add({
              type: "loading",
              title: t("Preparing triage…"),
              timeout: 0,
            });
          }
        }, 400)
      : undefined;
    try {
      if (!api) throw new Error("Triage connection is unavailable.");
      await startEnvironmentTriage({
        api,
        environmentId,
        stillViewing,
        connected: () =>
          connectedEnvironmentApi(environmentId) === api &&
          triageEnvironment(environmentId) !== null,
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
      clearTimeout(pendingTimer);
      if (pendingToastId !== undefined) toastManager.close(pendingToastId);
      pending.delete(environmentId);
      setBusy(false);
    }
  };

  return { busy, start };
}
