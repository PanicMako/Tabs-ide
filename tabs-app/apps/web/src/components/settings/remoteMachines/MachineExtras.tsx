import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { ConnectionGuideDialog } from "../ConnectionGuideDialog";
import {
  ConnectedEnvironmentManagedPolicy,
  PrimaryEnvironmentManagedPolicy,
} from "../EnvironmentManagedPolicy";
import { IssueTrackerSettings } from "../IssueTrackerSettings";
import { ManagedCloudConnections } from "../ManagedCloudConnections";
import { ServerVersionStatus } from "../ServerVersionStatus";
import { SettingsRow, SettingsSection } from "../SettingsLayout";
import { StandaloneReleaseTracks } from "../StandaloneReleaseTracks";
import { supportingFont } from "./fonts";
import type { MachinesController } from "./useMachines";

/**
 * Everything else the old Connections page offered: server versions and managed policy per
 * machine, release tracks, managed cloud machines, issue trackers and the two how-it-works guides.
 */
export function MachineExtras({ machines }: { machines: MachinesController }) {
  const saved = machines.machines.filter((machine) => machine.saved !== null);
  return (
    <div className="flex flex-col gap-8" data-slot="remote-extras">
      <SettingsSection
        title="Versions and updates"
        description="The server version each machine last reported, any policy set by your organisation, and release tracks for machines that can update themselves."
      >
        <div className="space-y-2 px-4 py-4 sm:px-5">
          <p className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">This Mac</p>
          <ServerVersionStatus />
          <PrimaryEnvironmentManagedPolicy />
        </div>
        {saved.map((machine) => (
          <div key={machine.id} className="space-y-2 border-t border-border/60 px-4 py-4 sm:px-5">
            <p className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
              {machine.label}
            </p>
            {machine.kind === "t3" ? (
              <p className="text-xs text-muted-foreground" style={supportingFont}>
                T3 Code does not report a Tabs version or release tracks.
              </p>
            ) : (
              <>
                <ServerVersionStatus environmentId={machine.id} />
                <ConnectedEnvironmentManagedPolicy environmentId={machine.id} />
                {machine.saved?.kind !== "relay" ? (
                  <StandaloneReleaseTracks environmentId={machine.id} label={machine.label} />
                ) : null}
              </>
            )}
          </div>
        ))}
      </SettingsSection>

      {hasCloudPublicConfig() ? (
        <SettingsSection title="Managed cloud machines">
          <ManagedCloudConnections />
        </SettingsSection>
      ) : null}

      <IssueTrackerSettings />

      <SettingsSection title="How connections work">
        <SettingsRow
          title="Connect to another machine"
          description="Four steps, in order."
          control={
            <ConnectionGuideDialog
              triggerLabel="How connections work"
              title="Connect to another machine"
              summary="Four steps, in order."
              points={[
                {
                  title: "Let the other machine in",
                  body: (
                    <>
                      On the machine you want to reach, open <strong>Remote Machines</strong> in
                      settings, choose <strong>This Mac</strong> and make a pairing code.
                    </>
                  ),
                },
                {
                  title: "Put both on one network",
                  body: "Run Tailscale on both devices for an encrypted connection with no firewall changes, or use the same local network.",
                },
                {
                  title: "Add it here",
                  body: (
                    <>
                      Choose <strong>Add a machine</strong>, pick the kind of computer, enter its
                      address, and continue.
                    </>
                  ),
                },
                {
                  title: "Approve the pairing",
                  body: "Paste the pairing code from the other machine to finish. The connection is encrypted.",
                },
              ]}
            />
          }
        />
        <SettingsRow
          title="Tailscale HTTPS"
          description="How a private, trusted address reaches this machine."
          control={
            <ConnectionGuideDialog
              triggerLabel="About Tailscale HTTPS"
              title="Tailscale HTTPS"
              summary="How a private, trusted address reaches this machine."
              points={[
                {
                  title: "A private network between your devices",
                  body: "Tailscale links your devices into one encrypted peer-to-peer network, so nothing is exposed to the open internet.",
                },
                {
                  title: "A name that stays put",
                  body: (
                    <>
                      MagicDNS gives each device a stable hostname such as{" "}
                      <code className="rounded-small bg-muted px-1.5 py-0.5 font-mono text-[12px] text-foreground">
                        my-server.ts.net
                      </code>
                      , instead of an IP address that changes.
                    </>
                  ),
                },
                {
                  title: "A real certificate",
                  body: "Tailscale provisions a trusted certificate for that name, so the browser shows verified HTTPS.",
                },
              ]}
            />
          }
        />
      </SettingsSection>
    </div>
  );
}
