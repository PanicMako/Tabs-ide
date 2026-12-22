import { PlusIcon, SmartphoneIcon } from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";

import { CustomerProfileSwitcher } from "~/components/CustomerProfileSwitcher";
import { PERSONAL_PROFILE_ID } from "~/connection/customerProfiles";
import { useCustomerProfiles } from "~/state/customerProfiles";
import { CustomerProfilesSettings } from "./CustomerProfilesSettings";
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
  { id: "profiles", label: "Profiles" },
  { id: "more", label: "More" },
] as const;
type TabId = (typeof TABS)[number]["id"];

/**
 * Settings, Remote Machines. One page, one list of machines and one SSH password prompt shared
 * by every tab: the passports, the add flow, this Mac's access and the status board.
 */
export function RemoteMachinesSettings({ showProfiles = false }: { showProfiles?: boolean } = {}) {
  const [destination, navigate] = useState<TabId | "phone">(showProfiles ? "profiles" : "machines");
  const profiles = useCustomerProfiles();
  const personal = profiles.activeId === PERSONAL_PROFILE_ID;
  const tabs = TABS.filter(({ id }) => personal || (id !== "add" && id !== "host"));
  const requested = destination === "phone" ? "host" : destination;
  const tab = tabs.some(({ id }) => id === requested) ? requested : "profiles";
  const machines = useMachines();
  const ssh = useSshPasswordPrompt();
  const scope = useId();

  const openSection = (target: TabId | "phone") => {
    navigate(target);
    document.getElementById(`${scope}-tab-${target === "phone" ? "host" : target}`)?.focus();
  };

  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!step && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const index = tabs.findIndex((entry) => entry.id === tab);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? tabs.length - 1
          : (index + step + tabs.length) % tabs.length;
    const target = tabs[next]!;
    openSection(target.id);
  };

  return (
    <div className="flex flex-col gap-6" data-slot="remote-machines">
      {machines.confirmDialog}
      <SshPasswordDialog prompt={ssh.prompt} onAnswer={ssh.answer} />
      <SettingsSectionHeader
        title="Remote Machines"
        description={
          tab === "profiles"
            ? "Choose which machines and local projects belong to each customer."
            : personal
              ? "Add a machine to control it from Tabs, or pair a phone on the machine you want to control."
              : "Only machines selected for this profile are available. Switch to Personal to add machines or manage phone access."
        }
        actions={
          <>
            {tab !== "profiles" && <CustomerProfileSwitcher />}
            {personal && window.desktopBridge && tab !== "host" && tab !== "profiles" ? (
              <Button variant="outline" size="sm" onClick={() => openSection("phone")}>
                <SmartphoneIcon />
                Pair a phone
              </Button>
            ) : null}
            {personal && tab !== "add" && tab !== "profiles" ? (
              <Button size="sm" onClick={() => openSection("add")}>
                <PlusIcon />
                Add a machine
              </Button>
            ) : null}
          </>
        }
      />
      <div
        role="tablist"
        aria-label="Remote Machines sections"
        className="flex flex-wrap items-center gap-x-5 gap-y-1 border-b border-border"
      >
        {tabs.map((entry) => {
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
              onClick={() => navigate(entry.id)}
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
        {tab === "machines" ? <MachinesOverview ctrl={machines} onNavigate={openSection} /> : null}
        {tab === "add" ? (
          <AddMachine
            machines={machines}
            waitingForPassword={ssh.prompt !== null}
            onOpenMachines={() => openSection("machines")}
          />
        ) : null}
        {tab === "host" ? <ThisMacAccess initialPhone={destination === "phone"} /> : null}
        {tab === "status" ? <MachineStatus machines={machines} /> : null}
        {tab === "profiles" ? <CustomerProfilesSettings /> : null}
        {tab === "more" ? <MachineExtras machines={machines} /> : null}
      </MotionEnter>
    </div>
  );
}
