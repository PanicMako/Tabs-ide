import "./usage.css";
import { useEffect, useId, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { RefreshCwIcon } from "lucide-react";
import {
  applyUsageCommand,
  usageActiveSubTabAtom,
  usageSummaryStateAtom,
  fetchUsageSummary,
  refreshAllProviderUsage,
  initUsageListeners,
  type UsageSubTab,
} from "../../../state/usage";
import { appAtomRegistry } from "../../../state/atomRegistry";
import { UsageTab } from "./UsageTab";
import { LimitsTab } from "./LimitsTab";
import { useQuotaMachine } from "../UsageProviderSettings";
import { connectedEnvironmentApi } from "../../../connection/environmentApiRegistry";
import { Button } from "../../ui/button";
import { SegmentedControl } from "../../ui/segmented-control";
import { cn } from "../../../lib/utils";
import { SettingsSectionHeader } from "../SettingsLayout";
import { MotionEnter } from "../../ui/motion-enter";
import { isCommandPaletteOpen } from "../../../commandPaletteContext";
import { isEditableTarget } from "../../../lib/editContextMenu";
import { resolveShortcutCommand } from "../../../keybindings";
import { useKeybindings } from "../../../state/settings";
import { isUsageCommand } from "../../../state/usageCommands";

const PAGES: ReadonlyArray<{ value: UsageSubTab; label: string; caption: string }> = [
  { value: "usage", label: "Usage", caption: "What your agents spent" },
  { value: "limits", label: "Limits", caption: "What your plans have left" },
];

export function UsageLimitsPage() {
  const keybindings = useKeybindings();
  const activeSubTab = useAtomValue(usageActiveSubTabAtom);
  const summaryState = useAtomValue(usageSummaryStateAtom);
  const [refreshingLimits, setRefreshingLimits] = useState(false);
  const machine = useQuotaMachine();
  const [failedMachine, setFailedMachine] = useState<string | null>(null);

  // Subscribes to pushed quota updates and starts the first scan; both outlive the page.
  useEffect(() => {
    initUsageListeners();
    void fetchUsageSummary();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || isCommandPaletteOpen()) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (
        isEditableTarget(target) ||
        target?.closest('select, [aria-modal="true"], [role="menu"]')
      ) {
        return;
      }
      const command = resolveShortcutCommand(event, keybindings, {
        context: { usagePageOpen: true, shellChromeFocus: document.hasFocus() },
      });
      if (!command || !isUsageCommand(command)) return;
      event.preventDefault();
      event.stopPropagation();
      applyUsageCommand(command);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [keybindings]);

  const refreshing = activeSubTab === "usage" ? summaryState.loading : refreshingLimits;
  const handleRefresh = async () => {
    if (activeSubTab === "usage") {
      await fetchUsageSummary(undefined, { force: true });
      return;
    }
    const id = machine.active?.environment.environmentId;
    if (!id) return;
    setRefreshingLimits(true);
    setFailedMachine(null);
    try {
      if (machine.selected) {
        const api = connectedEnvironmentApi(id);
        if (!api) throw Error();
        await api.server.refreshProviders();
        if (connectedEnvironmentApi(id) !== api) throw Error();
      } else if (!(await refreshAllProviderUsage())) {
        throw Error();
      }
    } catch {
      setFailedMachine(id);
    } finally {
      setRefreshingLimits(false);
    }
  };

  const tabId = useId();

  return (
    <div className="usage-page">
      <SettingsSectionHeader
        title="Usage & Limits"
        description="Where your tokens went, and how much of each plan is left."
        actions={
          <>
            <SegmentedControl
              value={activeSubTab}
              onValueChange={(value) => appAtomRegistry.set(usageActiveSubTabAtom, value)}
              options={PAGES.map(({ value, label, caption }) => ({
                value,
                label,
                title: caption,
                id: `${tabId}-${value}`,
                controls: `${tabId}-panel`,
              }))}
              aria-label="Usage settings section"
              itemRole="tab"
              size="sm"
            />
            <Button
              onClick={() => void handleRefresh()}
              disabled={refreshing || (activeSubTab === "limits" && !machine.active)}
              variant="outline"
              size="sm"
              aria-label={
                activeSubTab === "usage"
                  ? refreshing
                    ? "Refreshing usage"
                    : "Refresh usage"
                  : refreshing
                    ? "Refreshing limits"
                    : "Refresh limits"
              }
            >
              <RefreshCwIcon className={cn("size-3.5", refreshing && "animate-spin")} aria-hidden />
              Refresh
            </Button>
          </>
        }
      />
      <MotionEnter
        key={activeSubTab}
        preset="panel"
        role="tabpanel"
        id={`${tabId}-panel`}
        aria-labelledby={`${tabId}-${activeSubTab}`}
        className="min-w-0"
      >
        {activeSubTab === "usage" ? (
          <UsageTab />
        ) : (
          <>
            {failedMachine === machine.active?.environment.environmentId && (
              <p role="alert" className="mb-3 text-xs text-destructive">
                Couldn’t refresh limits. Check the machine connection and try again.
              </p>
            )}
            <LimitsTab machine={machine} />
          </>
        )}
      </MotionEnter>
    </div>
  );
}
