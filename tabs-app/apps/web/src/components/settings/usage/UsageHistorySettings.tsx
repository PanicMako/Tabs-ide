import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettingsPatch,
  type UsageModelSelector,
} from "@tabs/contracts";
import { useId, useState, type FormEvent } from "react";
import { useUpdateSettings } from "../../../hooks/useSettings";
import { useServerSettings } from "../../../state/settings";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Switch } from "../../ui/switch";
import { Textarea } from "../../ui/textarea";
import "../quiet-list.css";

function formatSelectors(selectors: readonly UsageModelSelector[] = []) {
  return selectors
    .map(({ provider, model }) => (provider ? `[${provider}] ${model}` : model))
    .join("\n");
}

function parseSelectors(value: string): UsageModelSelector[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const qualified = /^\[(?<provider>[^\]]+)\]\s+(?<model>.+)$/.exec(line)?.groups;
      const provider = qualified?.provider?.trim();
      const model = qualified?.model?.trim();
      return provider && model ? { provider, model } : { model: line };
    });
}

function UsageHistoryFields({ onSaved }: { readonly onSaved: () => void }) {
  const settings = useServerSettings();
  const { updateSettings } = useUpdateSettings();
  const daysId = useId();
  const unlimitedId = useId();
  const includeOnlyId = useId();
  const includeId = useId();
  const excludeId = useId();
  const helpId = useId();
  const retention =
    settings.usageHistoryRetentionDays ?? DEFAULT_SERVER_SETTINGS.usageHistoryRetentionDays;
  const filter = settings.usageModelFilter;
  const [unlimited, setUnlimited] = useState(retention === "unlimited");
  const [days, setDays] = useState(
    String(
      retention === "unlimited" ? DEFAULT_SERVER_SETTINGS.usageHistoryRetentionDays : retention,
    ),
  );
  const [includeText, setIncludeText] = useState(() => formatSelectors(filter?.include));
  const [includeOnly, setIncludeOnly] = useState(filter?.include !== undefined);
  const [excludeText, setExcludeText] = useState(() => formatSelectors(filter?.exclude));
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const include = parseSelectors(includeText);
    const exclude = parseSelectors(excludeText);
    const filterChanged =
      includeOnly !== (filter?.include !== undefined) ||
      (includeOnly && includeText !== formatSelectors(filter?.include)) ||
      excludeText !== formatSelectors(filter?.exclude);
    const patch: ServerSettingsPatch = {
      usageHistoryRetentionDays: unlimited ? "unlimited" : Number(days),
      ...(filterChanged
        ? {
            usageModelFilter: {
              ...(includeOnly ? { include } : {}),
              ...(exclude.length > 0 ? { exclude } : {}),
            },
          }
        : {}),
    };
    setSaving(true);
    setSaveFailed(false);
    if (await updateSettings(patch)) {
      onSaved();
    } else {
      setSaveFailed(true);
      setSaving(false);
    }
  }

  return (
    <form className="flex min-h-0 flex-col" onSubmit={(event) => void save(event)}>
      <DialogHeader>
        <DialogTitle>Usage history settings</DialogTitle>
        <DialogDescription>
          Choose how long Tabs keeps saved usage after the original transcripts are removed.
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col">
          <section className="flex flex-col gap-3 pb-5" aria-label="Retention">
            <h3 className="quiet-list-heading">Retention</h3>
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <Label htmlFor={unlimitedId}>Keep history indefinitely</Label>
                <span className="quiet-list-meta">Never remove saved usage by age.</span>
              </div>
              <Switch
                id={unlimitedId}
                checked={unlimited}
                disabled={saving}
                onCheckedChange={setUnlimited}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={daysId}>Days to keep</Label>
              <Input
                id={daysId}
                type="number"
                min={1}
                step={1}
                required
                disabled={saving || unlimited}
                value={days}
                onChange={(event) => setDays(event.target.value)}
              />
            </div>
          </section>
          <section
            className="flex flex-col gap-3 border-t border-border/55 pt-5"
            aria-label="Model filter"
          >
            <h3 className="quiet-list-heading">Model filter</h3>
            <p id={helpId} className="quiet-list-meta">
              Enter one model ID per line. Use a provider in brackets to scope a rule, for example
              [codex] gpt-5. Exclude rules take precedence.
            </p>
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <Label htmlFor={includeOnlyId}>Only include listed models</Label>
                <span className="quiet-list-meta">
                  Off means every model counts unless you exclude it.
                </span>
              </div>
              <Switch
                id={includeOnlyId}
                checked={includeOnly}
                disabled={saving}
                onCheckedChange={setIncludeOnly}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={includeId}>Include models</Label>
              <Textarea
                id={includeId}
                aria-describedby={helpId}
                rows={3}
                placeholder={
                  includeOnly ? "One model per line" : "Turn on the filter above to list models"
                }
                disabled={saving || !includeOnly}
                value={includeText}
                onChange={(event) => setIncludeText(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={excludeId}>Exclude models</Label>
              <Textarea
                id={excludeId}
                aria-describedby={helpId}
                rows={3}
                placeholder="None excluded"
                disabled={saving}
                value={excludeText}
                onChange={(event) => setExcludeText(event.target.value)}
              />
            </div>
          </section>
          {saveFailed && (
            <p role="alert" className="quiet-list-note" data-tone="error">
              Could not save usage history settings.
            </p>
          )}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" disabled={saving} />}>Cancel</DialogClose>
        <Button type="submit" disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function UsageHistorySettings({ onSaved }: { readonly onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="ghost" size="sm" />}>History settings</DialogTrigger>
      <DialogPopup>
        {open && (
          <UsageHistoryFields
            onSaved={() => {
              setOpen(false);
              onSaved();
            }}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}
