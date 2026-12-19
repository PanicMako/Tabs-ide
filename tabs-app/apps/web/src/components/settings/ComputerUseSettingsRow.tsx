// Adapted in spirit from Orca's computer-use permission onboarding: a guided checklist whose
// status refreshes by itself when the person comes back from System Settings.
import { CheckIcon, CircleDashedIcon, ExternalLinkIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ComputerUsePermissionStatus } from "@tabs/contracts";
import { ensureNativeApi } from "~/nativeApi";
import { useGsapSurface } from "~/hooks/useGsapSurface";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel } from "../ui/collapsible";
import { SegmentedControl } from "../ui/segmented-control";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { SettingsRow } from "./SettingsLayout";
import { computerUseReady, computerUseSetupSteps } from "./computerUsePermissionCopy";

type CheckState =
  | { readonly status: "idle" }
  | { readonly status: "checking"; readonly previous: ComputerUsePermissionStatus | null }
  | { readonly status: "done"; readonly result: ComputerUsePermissionStatus }
  | { readonly status: "failed" };

const POLL_MS = 2000;

export function ComputerUseSettingsRow() {
  const enabled = useSettings((settings) => settings.computerUseEnabled);
  const preferred = useSettings((settings) => settings.computerUsePreferredProvider);
  const { updateSettings } = useUpdateSettings();
  const [state, setState] = useState<CheckState>({ status: "idle" });
  const panelRef = useGsapSurface<HTMLDivElement>(undefined, "panel");
  const generation = useRef(0);

  const check = useCallback(() => {
    const request = ++generation.current;
    setState((current) => ({
      status: "checking",
      previous:
        current.status === "done"
          ? current.result
          : current.status === "checking"
            ? current.previous
            : null,
    }));
    return ensureNativeApi()
      .server.computerUsePermissions()
      .then((result) => {
        if (request !== generation.current) return;
        setState({ status: "done", result });
      })
      .catch(() => {
        if (request === generation.current) setState({ status: "failed" });
      });
  }, []);

  // Check when turned on, again whenever the window regains focus (the person is back from
  // System Settings), and every couple of seconds while a required step is still open.
  useEffect(() => {
    if (!enabled) {
      setState({ status: "idle" });
      return;
    }
    void check();
    const onFocus = () => {
      if (!document.hidden) void check();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      generation.current++;
      window.removeEventListener("focus", onFocus);
    };
  }, [enabled, check]);

  const result =
    state.status === "done" ? state.result : state.status === "checking" ? state.previous : null;
  const ready = result ? computerUseReady(result) : false;
  const supported = result?.platformSupported !== false;
  const macSetup = !result?.capabilities || result.capabilities.session === "macos";
  useEffect(() => {
    // Wait for each check to settle. Only macOS Accessibility is a required, pollable step.
    if (
      !enabled ||
      state.status !== "done" ||
      !supported ||
      !macSetup ||
      !state.result.runtimeAvailable ||
      state.result.accessibility
    )
      return;
    const timer = window.setTimeout(() => {
      if (!document.hidden) void check();
    }, POLL_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, state, supported, macSetup, check]);

  const openPane = (url: string) => {
    void ensureNativeApi()
      .shell.openExternal(url)
      .catch(() =>
        toastManager.add({
          type: "error",
          title: "Could not open System Settings",
          description: "Open System Settings > Privacy & Security yourself.",
        }),
      );
  };

  const capabilities = result?.capabilities;
  const details =
    result?.maturityNote && capabilities?.details.startsWith(result.maturityNote)
      ? capabilities.details.slice(result.maturityNote.length).trimStart()
      : capabilities?.details;
  const steps = result && supported && macSetup ? computerUseSetupSteps(result) : [];

  return (
    <SettingsRow
      searchId="computer-use"
      title="Computer use"
      description="Use @computer in chat to work with desktop apps. On Windows, enabling this downloads a small PowerShell runtime."
      control={
        <Switch
          aria-label="Computer use"
          checked={enabled}
          onCheckedChange={(checked) => void updateSettings({ computerUseEnabled: checked })}
        />
      }
    >
      <Collapsible open={enabled}>
        <CollapsiblePanel ref={panelRef}>
          <div className="mt-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm text-foreground">Preferred controller</span>
              <SegmentedControl<"tabs" | "codex">
                aria-label="Preferred controller"
                size="sm"
                value={preferred}
                onValueChange={(value) =>
                  void updateSettings({ computerUsePreferredProvider: value })
                }
                options={[
                  { value: "tabs", label: "Tabs" },
                  { value: "codex", label: "Codex native" },
                ]}
              />
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {preferred === "codex"
                ? "Codex threads can use the connected desktop plugin with its own approvals. If it’s unavailable, attach a window to use Tabs. Attached windows always use Tabs."
                : "Attach one window from the chat toolbar. You choose whether to allow mouse and keyboard input, and can take control at any time."}
            </p>
          </div>
          <p className="mt-4 text-sm text-foreground">Tabs permissions</p>
          <div className="mt-2 space-y-3" role="status" aria-live="polite">
            {state.status === "failed" ? (
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span>Could not read permission status.</span>
                <Button size="xs" variant="outline" onClick={() => void check()}>
                  <RefreshCwIcon /> Try again
                </Button>
              </div>
            ) : !result ? (
              <p className="text-xs text-muted-foreground">Checking permissions…</p>
            ) : !supported ? (
              <p className="text-xs text-muted-foreground">
                Computer use is unavailable on this platform.
              </p>
            ) : !result.runtimeAvailable ? (
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span>
                  {result.maturity === "preview" && !capabilities
                    ? "Could not load the Windows computer-use runtime. Check your connection and try again."
                    : "Could not start the desktop runtime. Check the desktop session and try again."}
                </span>
                <Button size="xs" variant="outline" onClick={() => void check()}>
                  <RefreshCwIcon /> Try again
                </Button>
              </div>
            ) : capabilities && capabilities.session !== "macos" ? (
              <>
                {result.maturity === "preview" && (
                  <p className="text-xs text-muted-foreground">
                    <span className="mr-1.5 rounded-[var(--radius-control)] border border-border/60 px-1.5 py-0.5 font-medium text-foreground">
                      Preview
                    </span>
                    {result.maturityNote}
                  </p>
                )}
                {details && <p className="text-xs text-muted-foreground">{details}</p>}
                <ul className="space-y-1 text-xs text-muted-foreground">
                  <li>
                    Window selection {capabilities.windowSelection ? "available" : "unavailable"}
                  </li>
                  <li>
                    Accessibility actions{" "}
                    {capabilities.accessibilityActions ? "available" : "unavailable"}
                  </li>
                  <li>Window capture {capabilities.windowCapture ? "available" : "unavailable"}</li>
                  <li>
                    Physical input {capabilities.foregroundInput ? "available" : "unavailable"}
                  </li>
                </ul>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={state.status === "checking"}
                  onClick={() => void check()}
                >
                  <RefreshCwIcon /> Check again
                </Button>
              </>
            ) : (
              <>
                <ol className="divide-y divide-border/60 rounded-control border border-border/60">
                  {steps.map((step, index) => (
                    <li key={step.id} className="flex flex-wrap items-start gap-3 px-3 py-3">
                      <span
                        className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-border/60 text-muted-foreground"
                        aria-hidden="true"
                      >
                        {step.state === "granted" ? (
                          <CheckIcon className="size-3 text-foreground" />
                        ) : (
                          <span className="text-[10px]">{index + 1}</span>
                        )}
                      </span>
                      <div className="min-w-0 flex-[1_1_12rem] space-y-0.5">
                        <p
                          className="text-sm text-foreground"
                          style={{ fontFamily: "var(--font-row, var(--font-sans))" }}
                        >
                          {step.title}
                          {step.optional ? (
                            <span className="ml-2 text-[11px] text-muted-foreground">Optional</span>
                          ) : null}
                        </p>
                        <p
                          className="text-xs leading-relaxed text-muted-foreground"
                          style={{ fontFamily: "var(--font-supporting, var(--font-sans))" }}
                        >
                          {step.detail}
                        </p>
                      </div>
                      {step.state === "granted" ? (
                        <span className="mt-0.5 text-[11px] text-muted-foreground">Allowed</span>
                      ) : (
                        <Button
                          size="xs"
                          className="ml-8 sm:ml-0"
                          variant={step.optional ? "outline" : "default"}
                          onClick={() => openPane(step.paneUrl)}
                        >
                          Open System Settings <ExternalLinkIcon />
                        </Button>
                      )}
                    </li>
                  ))}
                </ol>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  {ready ? (
                    <span className="flex items-center gap-1.5 text-foreground">
                      <CheckIcon className="size-3.5" /> Ready to attach a desktop window.
                    </span>
                  ) : (
                    <span className="flex items-center gap-1.5 text-muted-foreground">
                      <CircleDashedIcon className="size-3.5" /> Waiting for Accessibility. This
                      updates by itself when you come back.
                    </span>
                  )}
                  <Button
                    size="xs"
                    variant="ghost"
                    className="ml-auto"
                    disabled={state.status === "checking"}
                    onClick={() => void check()}
                  >
                    <RefreshCwIcon /> Check again
                  </Button>
                </div>
                {capabilities?.session === "macos" && !capabilities.foregroundInput ? (
                  <p className="text-xs text-muted-foreground">Physical input is unavailable.</p>
                ) : null}
                {!ready ? (
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    macOS may ask you to quit and reopen Tabs after you switch it on.
                  </p>
                ) : null}
              </>
            )}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </SettingsRow>
  );
}
