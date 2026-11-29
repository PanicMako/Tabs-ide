import { useState } from "react";
import { ArrowUpRightIcon, PlusIcon, TrashIcon } from "lucide-react";
import type { TeammateId } from "@tabs/contracts";
import { useSettings, useUpdateSettings } from "~/hooks/useSettings";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Input } from "../ui/input";
import { NotchAvatar } from "../teammates/NotchAvatar";
import { finishName, normalizeTeammateName } from "../teammates/teammates.logic";
import {
  openNewTeammate,
  openTeammatesPanel,
  useTeammatesUiStore,
} from "../teammates/teammatesStore";
import { useTeammateManagement, useTeammatesData } from "../teammates/useTeammates";
import { SettingsRow, SettingsSection, SettingsSectionHeader } from "./SettingsLayout";

const metaFont = { fontFamily: "var(--font-ui-meta, var(--font-sans))" };

/** The name reads as plain text until hovered or focused, so it is never shown twice. */
function TeammateNameField({ id, name }: { id: TeammateId; name: string }) {
  const { update } = useTeammateManagement();
  const [value, setValue] = useState(name);
  return (
    <Input
      className="h-8 w-full max-w-64 border-transparent bg-transparent px-2 text-sm font-medium shadow-none before:hidden hover:border-border focus-visible:border-ring"
      style={{ fontFamily: "var(--font-row, var(--font-sans))" }}
      aria-label={`Name of ${name}`}
      maxLength={64}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => {
        const next = normalizeTeammateName(value, name);
        if (next) void update(id, { name: next });
        else setValue(name);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setValue(name);
        }
      }}
    />
  );
}

/** Manage teammates: whether they're on, the avatar, and the list of teammates. */
export default function TeammatesSettings() {
  const enabled = useSettings((settings) => settings.teammatesEnabled);
  const { updateSettings } = useUpdateSettings();
  const { teammates, pinned } = useTeammatesData();
  const { remove, confirmDialog } = useTeammateManagement();
  const cornerHidden = useTeammatesUiStore((state) => state.cornerHidden);
  const setCornerHidden = useTeammatesUiStore((state) => state.setCornerHidden);
  const setPinned = useTeammatesUiStore((state) => state.setPinnedTeammateId);

  return (
    <div className="space-y-6">
      <SettingsSectionHeader
        title="Teammates"
        description="Long-lived AI teammates with a name, a personality and a memory. They chat with you, hand code work to normal threads and suggest what to do next."
        actions={
          enabled && teammates.length > 0 ? (
            <Button size="sm" onClick={openNewTeammate}>
              <PlusIcon /> New teammate
            </Button>
          ) : null
        }
      />

      <SettingsSection title="Notch">
        <SettingsRow
          title="Teammates"
          description="Turns the Notch feature on. Also available in Labs."
          control={
            <Switch
              aria-label="Teammates"
              checked={enabled}
              onCheckedChange={(checked) => void updateSettings({ teammatesEnabled: checked })}
            />
          }
        />
        {enabled ? (
          <>
            <SettingsRow
              title="Show the floating avatar"
              description="Off by default: your teammate sits in the top bar beside Settings as a pair of eyes. Turn this on for a small avatar you can drag anywhere in the window."
              control={
                <Switch
                  aria-label="Show the floating avatar"
                  checked={!cornerHidden}
                  onCheckedChange={(checked) => setCornerHidden(!checked)}
                />
              }
            />
            {teammates.length > 1 && pinned ? (
              <SettingsRow
                title="Teammate on the avatar"
                description="Which teammate the floating avatar shows."
                control={
                  <Select value={pinned.id} onValueChange={(value) => setPinned(String(value))}>
                    <SelectTrigger className="w-44" aria-label="Teammate on the avatar">
                      <SelectValue>{pinned.name}</SelectValue>
                    </SelectTrigger>
                    <SelectPopup align="end" alignItemWithTrigger={false}>
                      {teammates.map((teammate) => (
                        <SelectItem hideIndicator key={teammate.id} value={teammate.id}>
                          {teammate.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                }
              />
            ) : null}
          </>
        ) : null}
      </SettingsSection>

      {enabled ? (
        <SettingsSection
          title={teammates.length > 0 ? `Your teammates · ${teammates.length}` : "Your teammates"}
          description="Click a name to rename it. Pause, memory and personality live in the Teammates panel."
          headerAction={
            <Button size="sm" variant="ghost" onClick={() => openTeammatesPanel()}>
              Open Teammates <ArrowUpRightIcon />
            </Button>
          }
        >
          {teammates.length === 0 ? (
            <div className="flex flex-col items-center gap-3 px-5 py-10 text-center">
              <NotchAvatar className="size-12" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">No teammates yet</p>
                <p className="mx-auto max-w-sm text-xs leading-relaxed text-muted-foreground">
                  Pick a starting point, a name and a finish. Your first teammate takes a minute.
                </p>
              </div>
              <Button size="sm" onClick={openNewTeammate}>
                <PlusIcon /> New teammate
              </Button>
            </div>
          ) : (
            <ul aria-label="Your teammates" className="divide-y divide-border/50">
              {teammates.map((teammate) => (
                <li
                  key={teammate.id}
                  className="group flex items-center gap-3.5 px-4 py-3.5 transition-colors hover:bg-muted/25 focus-within:bg-muted/25 sm:px-5"
                >
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-[var(--radius-tile)] border border-border/60 bg-muted/40">
                    <NotchAvatar
                      className="size-7"
                      finish={teammate.finish}
                      mood={teammate.paused ? "sleeping" : "idle"}
                    />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="-ml-2">
                      <TeammateNameField
                        key={teammate.name}
                        id={teammate.id}
                        name={teammate.name}
                      />
                    </div>
                    <div
                      className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground"
                      style={metaFont}
                    >
                      <span className="flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className={
                            teammate.paused
                              ? "size-1.5 rounded-full bg-amber-500"
                              : "size-1.5 rounded-full bg-emerald-500"
                          }
                        />
                        {teammate.paused ? "Paused" : "Active"}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{finishName(teammate.finish)} finish</span>
                      {pinned?.id === teammate.id && teammates.length > 1 ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>On avatar</span>
                        </>
                      ) : null}
                    </div>
                  </div>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Delete ${teammate.name}`}
                    className="shrink-0 opacity-60 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:text-destructive focus-visible:opacity-100"
                    onClick={() => void remove(teammate)}
                  >
                    <TrashIcon />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </SettingsSection>
      ) : (
        <SettingsSection title="Your teammates">
          <div className="flex flex-col items-center gap-3 px-5 py-10 text-center">
            <NotchAvatar className="size-14" mood="sleeping" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">Teammates are off</p>
              <p className="mx-auto max-w-sm text-xs leading-relaxed text-muted-foreground">
                Turn them on to get a teammate who remembers your projects, chats with you and hands
                code work to normal threads.
              </p>
            </div>
            <Button size="sm" onClick={() => void updateSettings({ teammatesEnabled: true })}>
              Turn on
            </Button>
          </div>
        </SettingsSection>
      )}
      {confirmDialog}
    </div>
  );
}
