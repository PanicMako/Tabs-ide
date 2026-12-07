import { PlusIcon } from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";

import { Button } from "~/components/ui/button";
import { MotionEnter } from "~/components/ui/motion-enter";
import { cn } from "~/lib/utils";
import { SettingsSectionHeader } from "../SettingsLayout";
import { AddMachine } from "./AddMachine";
import { metaFont } from "./fonts";
import { MachineExtras } from "./MachineExtras";
import { MachineStatus } from "./MachineStatus";
import { MachinesOverview } from "./MachinesOverview";
import { SshPasswordDialog } from "./SshPasswordDialog";
import { ThisMacAccess } from "./ThisMacAccess";
import { useMachines } from "./useMachines";
import { useSshPasswordPrompt } from "./useSshPasswordPrompt";

const TABS = [
  { id: "machines", label: "Machines" },
  { id: "add", label: "Add a machine" },
  { id: "host", label: "This Mac" },
  { id: "status", label: "Status & balance" },
  { id: "more", label: "More" },
] as const;
type TabId = (typeof TABS)[number]["id"];

/**
 * Settings, Remote Machines. One page, one list of machines and one SSH password prompt shared
 * by every tab: the passports, the add flow, this Mac's access and the status board.
 */
export function RemoteMachinesSettings() {
  const [tab, setTab] = useState<TabId>("machines");
  const machines = useMachines();
  const ssh = useSshPasswordPrompt();
  const scope = useId();

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const index = TABS.findIndex((entry) => entry.id === tab);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? TABS.length - 1
          : (index + step + TABS.length) % TABS.length;
    const target = TABS[next]!;
    setTab(target.id);
    document.getElementById(`${scope}-tab-${target.id}`)?.focus();
  };

  return (
    <div className="flex flex-col gap-6" data-slot="remote-machines">
      {machines.confirmDialog}
      <SshPasswordDialog prompt={ssh.prompt} onAnswer={ssh.answer} />
      <SettingsSectionHeader
        title="Remote Machines"
        description="The computers your agents can run on, starting with this Mac."
        actions={
          tab !== "add" ? (
            <Button
              size="sm"
              onClick={() => {
                setTab("add");
                document.getElementById(`${scope}-tab-add`)?.focus();
              }}
            >
              <PlusIcon />
              Add a machine
            </Button>
          ) : undefined
        }
      />
      <div
        role="tablist"
        aria-label="Remote Machines sections"
        className="flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-border"
      >
        {TABS.map((entry) => {
          const active = entry.id === tab;
          return (
            <button
              key={entry.id}
              id={`${scope}-tab-${entry.id}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`${scope}-panel`}
              tabIndex={active ? 0 : -1}
              onClick={() => setTab(entry.id)}
              onKeyDown={onTabKey}
              className={cn(
                "relative -mb-px pb-2 text-xs outline-none transition-colors focus-visible:text-foreground focus-visible:underline focus-visible:underline-offset-4",
                active
                  ? "text-foreground after:pointer-events-none after:absolute after:-inset-x-[10%] after:bottom-0 after:h-px after:bg-current"
                  : "text-muted-foreground hover:text-foreground",
              )}
              style={metaFont}
            >
              {entry.label}
            </button>
          );
        })}
      </div>
      <MotionEnter
        key={tab}
        id={`${scope}-panel`}
        role="tabpanel"
        aria-labelledby={`${scope}-tab-${tab}`}
      >
        {tab === "machines" ? <MachinesOverview ctrl={machines} onNavigate={setTab} /> : null}
        {tab === "add" ? (
          <AddMachine
            machines={machines}
            waitingForPassword={ssh.prompt !== null}
            onOpenMachines={() => setTab("machines")}
          />
        ) : null}
        {tab === "host" ? <ThisMacAccess /> : null}
        {tab === "status" ? <MachineStatus machines={machines} /> : null}
        {tab === "more" ? <MachineExtras machines={machines} /> : null}
      </MotionEnter>
    </div>
  );
}
