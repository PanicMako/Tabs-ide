import type { DesktopDiscoveredSshHost } from "@tabs/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import {
  connectEnvironmentApi,
  disconnectEnvironmentApi,
} from "~/connection/environmentApiRegistry";
import { registerManualRemote, registerManualSsh } from "~/connection/manualConnections";
import {
  EMPTY_ADD_FORM,
  buildSshTarget,
  explainAddError,
  validateAddForm,
  type AddErrorInfo,
  type AddForm,
  type AddMethod,
  type PasteDetection,
} from "./addLogic";

/** The real stage the add call is in. Link and SSH each make one call, so only these are observable. */
type AddStep = "verify" | "ssh" | "t3";

export type AddPhase =
  | { readonly status: "idle" }
  | {
      readonly status: "running";
      readonly stage: string;
      readonly step: AddStep;
      readonly startedAt: number;
    }
  | { readonly status: "error"; readonly error: AddErrorInfo; readonly step: AddStep }
  | {
      readonly status: "done";
      readonly environmentId: string;
      readonly settingsAccess: boolean;
      readonly peerManagement: boolean;
    };

/**
 * Adding a machine: the form, validation, the register calls and the real progress. Saved and
 * connected machines, and the SSH password prompt, belong to the page, not to this hook.
 */
export function useAddMachine({
  isDesktop,
  reload,
}: {
  isDesktop: boolean;
  /** Refreshes the saved machines after one is added. */
  reload: () => Promise<void>;
}) {
  const [form, setForm] = useState<AddForm>(EMPTY_ADD_FORM);
  const [phase, setPhase] = useState<AddPhase>({ status: "idle" });
  const [discovered, setDiscovered] = useState<readonly DesktopDiscoveredSshHost[]>([]);
  const [discoveredLoading, setDiscoveredLoading] = useState(isDesktop);
  const inFlight = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    let active = true;
    if (typeof bridge.discoverSshHosts === "function") {
      void bridge
        .discoverSshHosts()
        .then((hosts) => active && setDiscovered(hosts))
        .catch(() => undefined)
        .finally(() => active && setDiscoveredLoading(false));
    } else setDiscoveredLoading(false);
    return () => {
      active = false;
    };
  }, []);

  const setField = useCallback(<K extends keyof AddForm>(key: K, value: AddForm[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  }, []);
  const setMethod = useCallback((method: AddMethod) => {
    setForm((current) => ({ ...current, method }));
    setPhase((current) => (current.status === "running" ? current : { status: "idle" }));
  }, []);
  const applyPaste = useCallback((detection: PasteDetection, method: AddMethod) => {
    setForm((current) => ({ ...current, ...detection.patch, method }));
    setPhase((current) => (current.status === "running" ? current : { status: "idle" }));
  }, []);

  /** Why the form cannot be submitted yet, or null when it can. */
  const invalid = useMemo(() => validateAddForm(form, isDesktop), [form, isDesktop]);

  const submit = useCallback(async () => {
    if (inFlight.current) return;
    const problem = validateAddForm(form, isDesktop);
    if (problem) {
      toastManager.add({ type: "error", title: "Check the details", description: problem });
      return;
    }
    inFlight.current = true;
    const startedAt = Date.now();
    let lastStep: AddStep = "verify";
    const settingsAccess = form.method === "link" && form.settingsAccess;
    const peerManagement = form.method === "link" && form.peerManagement;
    const stage = (label: string, step: AddStep) => {
      lastStep = step;
      if (alive.current) setPhase({ status: "running", stage: label, step, startedAt });
    };
    try {
      let environmentId: string;
      if (form.method === "link") {
        stage("Reaching the address and checking the pairing code", "verify");
        environmentId = await registerManualRemote({
          host: form.address,
          pairingCode: form.code,
          requestSettingsAccess: settingsAccess,
          requestPeerManagement: peerManagement,
        });
        if (settingsAccess || peerManagement) disconnectEnvironmentApi(environmentId);
      } else {
        stage(
          "Signing in over SSH and checking the server. The first time can take a while",
          "ssh",
        );
        environmentId = await registerManualSsh(buildSshTarget(form, discovered));
        if (form.method === "t3") {
          stage("Connecting to T3 Code", "t3");
          await reload();
          await connectEnvironmentApi(environmentId);
        }
      }
      await reload();
      if (alive.current) {
        setPhase({ status: "done", environmentId, settingsAccess, peerManagement });
      }
      toastManager.add({
        type: "success",
        title: peerManagement
          ? "Linked-environment access saved"
          : settingsAccess
            ? "Settings access saved"
            : "Machine saved",
        description:
          settingsAccess || peerManagement
            ? "Select Connect on the saved machine to use the new permissions."
            : "The machine was verified and saved.",
      });
    } catch (error) {
      if (alive.current) {
        setForm((current) => (current.method === "link" ? { ...current, code: "" } : current));
        setPhase({ status: "error", error: explainAddError(form.method, error), step: lastStep });
      }
    } finally {
      inFlight.current = false;
    }
  }, [discovered, form, isDesktop, reload]);

  /** Back to editing the details, keeping what was typed. */
  const editAgain = useCallback(() => setPhase({ status: "idle" }), []);
  /** Clear everything for another machine. */
  const reset = useCallback((method?: AddMethod) => {
    setForm({ ...EMPTY_ADD_FORM, method: method ?? "link" });
    setPhase({ status: "idle" });
  }, []);

  return {
    isDesktop,
    form,
    setField,
    setMethod,
    applyPaste,
    discovered,
    discoveredLoading,
    invalid,
    phase,
    busy: phase.status === "running",
    submit,
    editAgain,
    reset,
  };
}

export type AddMachineController = ReturnType<typeof useAddMachine>;
