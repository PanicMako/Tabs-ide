import {
  DEFAULT_SNOOZE_PRESETS,
  MAX_SNOOZE_PRESET_MINUTES,
  MAX_SNOOZE_PRESETS,
  SnoozePresetDay,
  type SnoozePresetSetting,
} from "@tabs/contracts/settings";
import { useState } from "react";
import { snoozePresetId } from "../../state/snoozePresets";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { QuietList, QuietListRow } from "./QuietList";
import { SettingsRow } from "./SettingsLayout";

function describePreset(preset: SnoozePresetSetting): string {
  if (preset.kind === "at") {
    const day = preset.day.charAt(0).toUpperCase() + preset.day.slice(1);
    return `${day} at ${preset.time}`;
  }
  const { minutes } = preset;
  const [amount, unit] =
    minutes % 1440 === 0
      ? [minutes / 1440, "day"]
      : minutes % 60 === 0
        ? [minutes / 60, "hour"]
        : [minutes, "minute"];
  return `In ${amount} ${unit}${amount === 1 ? "" : "s"}`;
}

interface PresetRow {
  id: number;
  preset: SnoozePresetSetting;
}

export function SnoozePresetsSettings({
  presets,
  onSave,
}: {
  presets: readonly SnoozePresetSetting[];
  onSave: (value: readonly SnoozePresetSetting[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<PresetRow[]>([]);
  const [nextId, setNextId] = useState(0);
  const load = (items: readonly SnoozePresetSetting[]) => {
    setRows(items.map((preset, id) => ({ id, preset })));
    setNextId(items.length);
  };
  const change = (id: number, preset: SnoozePresetSetting) =>
    setRows((current) => current.map((row) => (row.id === id ? { id, preset } : row)));
  const keys = rows.map(({ preset }) => snoozePresetId(preset));
  const hasDuplicate = new Set(keys).size !== keys.length;
  const invalid = rows.some(({ preset }) =>
    preset.kind === "after"
      ? !Number.isInteger(preset.minutes) ||
        preset.minutes < 1 ||
        preset.minutes > MAX_SNOOZE_PRESET_MINUTES
      : !/^([01]\d|2[0-3]):[0-5]\d$/.test(preset.time),
  );
  return (
    <SettingsRow
      searchId="snooze-presets"
      title="Snooze presets"
      description="Set the wake times offered in the thread’s Snooze menu."
      control={
        <Dialog
          open={open}
          onOpenChange={(next) => {
            if (next) load(presets);
            setOpen(next);
          }}
        >
          <DialogTrigger render={<Button size="xs" variant="outline" />}>
            Edit snooze presets
          </DialogTrigger>
          <DialogPopup className="max-h-[75vh] overflow-auto">
            <DialogTitle>Snooze presets</DialogTitle>
            <DialogDescription>Choose a delay or a local time for each option.</DialogDescription>
            <div className="mt-3 grid gap-0">
              {rows.map(({ id, preset }, index) => (
                <div
                  key={id}
                  className="flex flex-wrap items-center gap-2 border-b border-border/55 py-2.5 first:border-t"
                >
                  <Select
                    value={preset.kind === "after" ? "after" : preset.day}
                    onValueChange={(value) => {
                      if (value === "after")
                        change(id, {
                          kind: "after",
                          minutes: preset.kind === "after" ? preset.minutes : 60,
                        });
                      else {
                        const day = SnoozePresetDay.literals.find(
                          (candidate) => candidate === value,
                        );
                        if (day)
                          change(id, {
                            kind: "at",
                            day,
                            time: preset.kind === "at" ? preset.time : "09:00",
                          });
                      }
                    }}
                  >
                    <SelectTrigger aria-label={`Wake rule ${index + 1}`} className="w-32">
                      <SelectValue>
                        <span className="capitalize">
                          {preset.kind === "after" ? "In minutes" : preset.day}
                        </span>
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="after">In minutes</SelectItem>
                      {SnoozePresetDay.literals.map((day) => (
                        <SelectItem className="capitalize" key={day} value={day}>
                          {day}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                  {preset.kind === "after" ? (
                    <Input
                      className="w-28"
                      type="number"
                      min={1}
                      max={MAX_SNOOZE_PRESET_MINUTES}
                      aria-label={`Minutes for preset ${index + 1}`}
                      value={preset.minutes || ""}
                      onChange={(event) =>
                        change(id, { ...preset, minutes: Number(event.currentTarget.value) })
                      }
                    />
                  ) : (
                    <Input
                      className="w-28"
                      type="time"
                      aria-label={`Time for preset ${index + 1}`}
                      value={preset.time}
                      onChange={(event) =>
                        change(id, { ...preset, time: event.currentTarget.value })
                      }
                    />
                  )}
                  <Button
                    size="xs"
                    variant="ghost"
                    className="ml-auto"
                    aria-label={`Remove preset ${index + 1}`}
                    onClick={() => setRows((current) => current.filter((row) => row.id !== id))}
                  >
                    Remove
                  </Button>
                </div>
              ))}
              {rows.length === 0 && (
                <p className="quiet-list-empty">
                  No presets. Add one, or restore the defaults, so Snooze has quick choices.
                </p>
              )}
              {hasDuplicate && (
                <p role="status" className="quiet-list-note">
                  Choose a different time for each preset.
                </p>
              )}
              {invalid && (
                <p role="status" className="quiet-list-note">
                  Enter a valid time or a delay of 1 minute to 30 days.
                </p>
              )}
            </div>
            <DialogFooter>
              <Button size="xs" variant="ghost" onClick={() => load(DEFAULT_SNOOZE_PRESETS)}>
                Restore defaults
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={rows.length >= MAX_SNOOZE_PRESETS}
                onClick={() => {
                  const minutes =
                    [30, 60, 120, 180, 360, 720, 1440, 2880].find(
                      (minutes) => !keys.includes(`after:${minutes}`),
                    ) ?? 60;
                  setRows((current) => [
                    ...current,
                    { id: nextId, preset: { kind: "after", minutes } },
                  ]);
                  setNextId(nextId + 1);
                }}
              >
                Add preset
              </Button>
              <Button
                size="xs"
                disabled={invalid || hasDuplicate}
                onClick={() => {
                  onSave(rows.map(({ preset }) => preset));
                  setOpen(false);
                }}
              >
                Save
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      }
    >
      <div className="mt-3" data-slot="snooze-presets-list">
        <QuietList
          aria-label="Current snooze presets"
          empty="No presets yet. Edit snooze presets to add the wake times you use most."
        >
          {presets.length > 0
            ? presets.map((preset) => (
                <QuietListRow key={snoozePresetId(preset)} label={describePreset(preset)} />
              ))
            : null}
        </QuietList>
      </div>
    </SettingsRow>
  );
}
