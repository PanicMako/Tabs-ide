import { useAtomValue } from "@effect/atom-react";
import { useQuery } from "@tanstack/react-query";
import {
  Building2Icon,
  CheckIcon,
  FolderIcon,
  MonitorIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
  UserRoundIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Switch } from "~/components/ui/switch";
import {
  createCustomerProfile,
  deleteCustomerProfile,
  PERSONAL_PROFILE_ID,
  switchCustomerProfile,
  updateCustomerProfile,
  type CustomerProfile,
} from "~/connection/customerProfiles";
import { listAllManualConnections } from "~/connection/manualConnections";
import { listAllPeerLinks } from "~/connection/peerLinks";
import { useConfirm } from "~/hooks/useConfirm";
import { cn } from "~/lib/utils";
import { useCustomerProfiles } from "~/state/customerProfiles";
import { environmentTagPreferencesAtom } from "~/state/environmentTags";
import { readModelStateAtom } from "~/state/readModel";
import { serverConfigAtom } from "~/state/settings";
import { SettingsSection } from "../SettingsLayout";
import { metaFont, rowFont, supportingFont } from "./fonts";
import { KIND_LABEL } from "./useMachines";

interface Choice {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
}

function useProfileInventory() {
  const config = useAtomValue(serverConfigAtom);
  const primary =
    useAtomValue(environmentTagPreferencesAtom).primaryEnvironmentId ??
    config?.environment.environmentId;
  const projects = useAtomValue(readModelStateAtom, (state) => state.projects);
  const saved = useQuery({
    queryKey: ["manualConnections", "profile-inventory"],
    queryFn: () => listAllManualConnections(),
    retry: false,
    gcTime: 0,
  });
  const peers = useQuery({
    queryKey: ["remote-machines", "host", "peer-links", "profile-inventory"],
    queryFn: () => listAllPeerLinks(),
    enabled: Boolean(window.desktopBridge && config?.environment.capabilities.peerLinks),
    retry: false,
    gcTime: 0,
  });
  const machines = new Map<string, Choice>();
  for (const peer of peers.data?.links ?? []) {
    machines.set(peer.environmentId, {
      id: peer.environmentId,
      name: peer.label,
      detail: "Linked",
    });
  }
  for (const connection of saved.data ?? []) {
    machines.set(connection.environmentId, {
      id: connection.environmentId,
      name: connection.label,
      detail: KIND_LABEL[connection.kind],
    });
  }
  if (primary) machines.delete(primary);
  return {
    localReady: Boolean(primary),
    machines: [...machines.values()].toSorted((a, b) => a.name.localeCompare(b.name)),
    loading: saved.isLoading || peers.isLoading,
    failed: saved.isError || peers.isError,
    retry: () => {
      if (saved.isError) void saved.refetch();
      if (peers.isError) void peers.refetch();
    },
    local: projects
      .filter(
        (project) =>
          project.environmentId === undefined ||
          project.environmentId === "primary" ||
          project.environmentId === primary,
      )
      .map((project) => ({ id: project.id, name: project.name, detail: project.cwd }))
      .toSorted((a, b) => a.name.localeCompare(b.name)),
  };
}

function ProfileChoices({
  kind,
  items,
  selected,
  onChange,
  empty,
  complete,
}: {
  kind: "Remote machines" | "Local projects";
  items: readonly Choice[];
  selected: readonly string[];
  onChange: (next: readonly string[]) => void;
  empty: string;
  complete: boolean;
}) {
  const heading = useId();
  const [query, setQuery] = useState("");
  const Icon = kind === "Remote machines" ? MonitorIcon : FolderIcon;
  const visible = items.filter((item) =>
    `${item.name} ${item.detail}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const missing = selected.filter((id) => !items.some((item) => item.id === id));
  return (
    <div role="group" aria-labelledby={heading} className="min-w-0 space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h3 id={heading} className="text-[13px] font-medium" style={rowFont}>
          {kind}
        </h3>
        <span className="text-xs tabular-nums text-muted-foreground" style={metaFont}>
          {selected.length} selected
        </span>
      </div>
      {items.length > 7 || query ? (
        <Input
          nativeInput
          type="search"
          placeholder={`Filter ${kind.toLowerCase()}`}
          aria-label={`Filter ${kind.toLowerCase()}`}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      ) : null}
      {visible.length ? (
        <div className="max-h-64 divide-y divide-border/60 overflow-y-auto overscroll-contain">
          {visible.map((item) => (
            <label key={item.id} className="flex cursor-pointer items-center gap-3 px-1 py-2.5">
              <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px]" style={rowFont}>
                  {item.name}
                </span>
                <span
                  className="block truncate text-xs text-muted-foreground"
                  style={supportingFont}
                >
                  {item.detail}
                </span>
              </span>
              <Switch
                aria-label={item.name}
                checked={selected.includes(item.id)}
                onCheckedChange={(checked) =>
                  onChange(
                    checked ? [...selected, item.id] : selected.filter((id) => id !== item.id),
                  )
                }
              />
            </label>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground" style={supportingFont}>
          {query ? "No matches." : empty}
        </p>
      )}
      {complete && missing.length > 0 ? (
        <p className="text-xs text-muted-foreground" style={supportingFont}>
          {missing.length} unavailable. Your saved selection is kept.{" "}
          <button
            type="button"
            className="underline underline-offset-2"
            onClick={() => onChange(selected.filter((id) => !missing.includes(id)))}
          >
            Clear unavailable
          </button>
        </p>
      ) : null}
    </div>
  );
}

function ProfileEditor({
  profile,
  onClose,
}: {
  profile: CustomerProfile | null;
  onClose: () => void;
}) {
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameInput.current?.focus();
  }, []);
  const [name, setName] = useState(profile?.name ?? "");
  const [machineIds, setMachineIds] = useState<readonly string[]>(profile?.machineIds ?? []);
  const [localProjectIds, setLocalProjectIds] = useState<readonly string[]>(
    profile?.localProjectIds ?? [],
  );
  const [error, setError] = useState<string | null>(null);
  const inventory = useProfileInventory();
  const { confirm, confirmDialog } = useConfirm();
  const errorId = useId();
  const remove = async () => {
    if (
      !profile ||
      !(await confirm(
        `Delete “${profile.name}” and its saved tab layout? This keeps the projects, threads and saved connections. Deleting the active profile returns you to Personal.`,
      ))
    )
      return;
    try {
      deleteCustomerProfile(profile.id);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete this profile.");
    }
  };
  return (
    <SettingsSection
      title={profile ? "Edit profile" : "New profile"}
      description="Choose what appears in this workspace. Each selected machine includes its projects and threads. Newly connected machines stay in Personal until you add them here."
    >
      {confirmDialog}
      <form
        className="@container/profile-editor space-y-5 p-5"
        onSubmit={(event) => {
          event.preventDefault();
          try {
            const input = { name, machineIds, localProjectIds };
            if (profile) updateCustomerProfile(profile.id, input);
            else createCustomerProfile(input, { activate: true });
            onClose();
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : "Could not save this profile.");
          }
        }}
      >
        <label className="block space-y-2 text-xs" style={rowFont}>
          Profile name
          <Input
            nativeInput
            ref={nameInput}
            value={name}
            maxLength={80}
            placeholder="Customer or organization"
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => {
              setName(event.currentTarget.value);
              setError(null);
            }}
          />
        </label>
        {inventory.loading ? (
          <p className="text-xs text-muted-foreground" role="status">
            Loading machines…
          </p>
        ) : (
          <ProfileChoices
            kind="Remote machines"
            complete={!inventory.failed}
            items={inventory.machines}
            selected={machineIds}
            onChange={setMachineIds}
            empty="No saved machines. Add one from Personal."
          />
        )}
        {inventory.failed ? (
          <p className="text-xs text-muted-foreground" role="alert">
            Some machines could not be loaded.{" "}
            <button
              type="button"
              className="underline underline-offset-2"
              onClick={inventory.retry}
            >
              Try again
            </button>
          </p>
        ) : null}
        <ProfileChoices
          kind="Local projects"
          complete={inventory.localReady}
          items={inventory.local}
          selected={localProjectIds}
          onChange={setLocalProjectIds}
          empty="Projects you add on this Mac will appear here."
        />
        {error && (
          <p className="text-xs text-red-700 dark:text-red-300" role="alert" id={errorId}>
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/60 pt-4">
          {profile ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label="Delete profile"
              className="mr-auto text-muted-foreground hover:text-destructive @max-[23rem]/profile-editor:px-2"
              onClick={() => void remove()}
            >
              <Trash2Icon aria-hidden />
              <span className="@max-[23rem]/profile-editor:sr-only">Delete profile</span>
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!name.trim()}>
            {profile ? "Save changes" : "Create and switch"}
          </Button>
        </div>
      </form>
    </SettingsSection>
  );
}

function summary(profile: CustomerProfile) {
  if (!profile.machineIds || !profile.localProjectIds) return "All machines and local projects";
  const count = (n: number, label: string) => `${n} ${label}${n === 1 ? "" : "s"}`;
  return `${count(profile.machineIds.length, "machine")} · ${count(profile.localProjectIds.length, "local project")}`;
}

export function CustomerProfilesSettings() {
  const state = useCustomerProfiles();
  const [editor, setEditor] = useState<CustomerProfile | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { confirm, confirmDialog } = useConfirm();
  const activate = (id: string) => {
    try {
      switchCustomerProfile(id);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not switch profiles.");
    }
  };
  if (state.damaged) {
    return (
      <SettingsSection
        searchId="customer-profiles"
        title="Profiles unavailable"
        description="Tabs couldn’t read the profiles on this device. Remote machines are paused."
      >
        {confirmDialog}
        <div className="space-y-3 p-5 text-xs">
          <p>
            Try reopening Tabs. Restoring Personal replaces the unreadable profile list and makes
            all saved machines available again.
          </p>
          <Button
            size="sm"
            onClick={async () => {
              if (await confirm("Replace the unreadable profiles and return to Personal?"))
                activate(PERSONAL_PROFILE_ID);
            }}
          >
            Restore Personal
          </Button>
          {error && <p role="alert">{error}</p>}
        </div>
      </SettingsSection>
    );
  }
  if (editor) {
    return (
      <ProfileEditor profile={editor === "new" ? null : editor} onClose={() => setEditor(null)} />
    );
  }
  return (
    <div className="space-y-4">
      <SettingsSection
        title="Customer profiles"
        searchId="customer-profiles"
        description="Switch customers without mixing their tabs or conversations. Tabs remembers the open projects and last thread for each profile."
        headerAction={
          <Button variant="outline" size="sm" onClick={() => setEditor("new")}>
            <PlusIcon aria-hidden /> New profile
          </Button>
        }
      >
        <div className="divide-y divide-border/60 px-4 sm:px-5">
          {state.profiles.map((profile) => {
            const active = profile.id === state.activeId;
            const personal = profile.id === PERSONAL_PROFILE_ID;
            const Icon = personal ? UserRoundIcon : Building2Icon;
            return (
              <div key={profile.id} className="flex min-w-0 items-center gap-2 py-1">
                <button
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-control px-2 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
                  type="button"
                  aria-label={`Switch to ${profile.name}`}
                  aria-pressed={active}
                  onClick={() => activate(profile.id)}
                >
                  <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium" style={rowFont}>
                      {profile.name}
                    </span>
                    <span className="block text-xs text-muted-foreground" style={supportingFont}>
                      {summary(profile)}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "inline-flex items-center gap-1 text-xs",
                      !active && "text-muted-foreground",
                    )}
                    style={metaFont}
                  >
                    {active && <CheckIcon className="size-3.5" aria-hidden />}
                    {active ? "Active" : "Switch"}
                  </span>
                </button>
                {personal ? (
                  <span className="w-8" />
                ) : (
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Edit ${profile.name}`}
                    onClick={() => setEditor(profile)}
                  >
                    <PencilIcon className="size-3.5" />
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      </SettingsSection>
      {error && (
        <p className="text-xs text-red-700 dark:text-red-300" role="alert">
          {error}
        </p>
      )}
      <p
        className="max-w-prose text-xs leading-relaxed text-muted-foreground"
        style={supportingFont}
      >
        Profiles stay on this device. Switching disconnects excluded machines. Anyone using this
        copy of Tabs can switch back to Personal. Phone access and existing shares stay unchanged.
      </p>
    </div>
  );
}
