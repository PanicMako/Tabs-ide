import type { ProviderDriverKind } from "@tabs/contracts";
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronRightIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SimpleSelect } from "../ui/simple-select";
import { Switch } from "../ui/switch";
import {
  DESCRIPTOR_PRESETS_BY_KIND,
  descriptorFromPreset,
  descriptorsFromCapabilities,
  emptyEditorChoice,
  emptyEditorDescriptor,
  startModelEdit,
  matchesModelFilter,
  type EditorDescriptor,
  type EditorChoice,
  type ModelCatalog,
  type ModelEdit,
} from "./customModelEditor.logic";

function ModelOption({
  option,
  index,
  update,
  remove,
}: {
  option: EditorDescriptor;
  index: number;
  update: (change: Partial<EditorDescriptor>) => void;
  remove: () => void;
}) {
  const label = "Option " + (index + 1);
  const changeChoice = (key: string, patch: Partial<EditorChoice>) =>
    update({
      choices: option.choices.map((choice) => {
        if (choice.key === key) return { ...choice, ...patch };
        return patch.isDefault ? { ...choice, isDefault: false } : choice;
      }),
    });
  return (
    <section
      className="grid min-w-0 gap-2.5 rounded-2xl border border-border/60 bg-muted/20 p-3"
      aria-label={label}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-xs font-medium">{label}</span>
        <SimpleSelect
          aria-label={label + " type"}
          options={[
            { label: "Choices", value: "select" },
            { label: "Toggle", value: "boolean" },
          ]}
          value={option.type}
          onValueChange={(type) => update({ type: type === "boolean" ? "boolean" : "select" })}
        />
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={"Remove option " + (index + 1)}
          onClick={remove}
        >
          <Trash2Icon className="size-3.5 text-muted-foreground" />
        </Button>
      </div>
      <div className="grid min-w-0 grid-cols-2 gap-2">
        <Input
          aria-label={label + " ID"}
          placeholder="Option ID"
          className="font-mono text-xs"
          spellCheck={false}
          autoComplete="off"
          value={option.id}
          onChange={(event) => update({ id: event.target.value })}
        />
        <Input
          aria-label={label + " label"}
          placeholder="Label"
          dir="auto"
          value={option.label}
          onChange={(event) => update({ label: event.target.value })}
        />
      </div>
      {option.type === "boolean" ? (
        <label className="flex items-center justify-between gap-2 text-xs">
          On by default
          <Switch
            aria-label={label + " on by default"}
            checked={option.currentBooleanValue === true}
            onCheckedChange={(checked) => update({ currentBooleanValue: checked })}
          />
        </label>
      ) : (
        <div className="grid min-w-0 gap-1.5 border-t border-border/60 pt-2.5">
          {option.choices.length > 0 && (
            <div
              className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_3rem_1.5rem] gap-1.5 px-0.5 text-[11px] text-muted-foreground"
              aria-hidden
            >
              <span>Value</span>
              <span>Label</span>
              <span className="text-center">Default</span>
            </div>
          )}
          {option.choices.map((choice, i) => {
            const name = label + " choice " + (i + 1);
            return (
              <div
                key={choice.key}
                className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)_3rem_1.5rem] items-center gap-1.5"
              >
                <Input
                  aria-label={name + " value"}
                  size="sm"
                  spellCheck={false}
                  autoComplete="off"
                  className="font-mono text-xs"
                  value={choice.id}
                  onChange={(event) => changeChoice(choice.key, { id: event.target.value })}
                />
                <Input
                  aria-label={name + " label"}
                  size="sm"
                  dir="auto"
                  placeholder={choice.id || "Optional"}
                  value={choice.label}
                  onChange={(event) => changeChoice(choice.key, { label: event.target.value })}
                />
                <Button
                  type="button"
                  size="icon-sm"
                  variant={choice.isDefault ? "secondary" : "ghost"}
                  className="justify-self-center rounded-full"
                  aria-label={name + " default"}
                  aria-pressed={choice.isDefault}
                  onClick={() => changeChoice(choice.key, { isDefault: !choice.isDefault })}
                >
                  {choice.isDefault ? (
                    <CheckIcon className="size-3.5" />
                  ) : (
                    <span className="size-3.5 rounded-full border border-foreground/25" />
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={"Remove " + name.toLowerCase()}
                  onClick={() =>
                    update({ choices: option.choices.filter((item) => item.key !== choice.key) })
                  }
                >
                  <XIcon className="size-3 text-muted-foreground" />
                </Button>
              </div>
            );
          })}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="justify-self-start text-muted-foreground"
            aria-label={"Add choice to option " + (index + 1)}
            onClick={() => update({ choices: [...option.choices, emptyEditorChoice()] })}
          >
            <PlusIcon className="mr-1 size-3.5" />
            Add choice
          </Button>
        </div>
      )}
    </section>
  );
}

export function AccountModels({
  driver,
  catalog,
  edit,
  idError,
  onEdit,
}: {
  driver: ProviderDriverKind;
  catalog: ModelCatalog;
  edit: ModelEdit | null;
  idError: string | undefined;
  onEdit: (edit: ModelEdit | null) => void;
}) {
  const [filter, setFilter] = useState("");
  if (!edit) {
    const needle = filter.trim().normalize().toLowerCase();
    const models = catalog.listed.filter((model) => matchesModelFilter(model, needle));
    return (
      <div className="grid min-w-0 gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Input
            className="min-w-24 flex-1"
            type="search"
            dir="auto"
            placeholder="Filter models"
            aria-label="Filter account models"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || !filter) return;
              if (event.key === "Escape") {
                event.stopPropagation();
                event.preventDefault();
                setFilter("");
              }
              if (event.key === "Enter" && models.length === 1) {
                event.preventDefault();
                onEdit(startModelEdit(catalog, models[0]!.slug));
              }
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-auto max-w-full whitespace-normal py-1"
            onClick={() => onEdit(startModelEdit(catalog))}
          >
            <PlusIcon className="mr-1 size-3.5" />
            Add model
          </Button>
        </div>
        {models.length === 0 ? (
          <p className="py-5 text-center text-xs text-muted-foreground">
            {needle ? "No matching models." : "Use an ID supported by this account to add a model."}
          </p>
        ) : (
          <div className="-mx-1.5 grid max-h-[19.375rem] min-w-0 gap-0.5 overflow-y-auto px-1.5">
            {models.map((model) => (
              <button
                key={model.slug}
                aria-label={"Edit model " + model.slug}
                type="button"
                className="group flex min-w-0 items-center gap-2 rounded-xl px-2 py-2 text-left hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
                onClick={() => onEdit(startModelEdit(catalog, model.slug))}
              >
                <span className="grid min-w-0 flex-1 gap-0.5">
                  <span className="truncate text-xs font-medium" dir="auto">
                    {model.name}
                  </span>
                  {model.name !== model.slug && (
                    <code className="truncate text-[11px] text-muted-foreground" dir="ltr">
                      {model.slug}
                    </code>
                  )}
                </span>
                {model.isCustom && (
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                    Custom
                  </span>
                )}
                <ChevronRightIcon className="size-3.5 text-muted-foreground/60 group-hover:text-foreground" />
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }
  const { draft, initial, builtIn, remove } = edit;
  const { descriptors } = draft;
  const change = (patch: Partial<typeof draft>) =>
    onEdit({ ...edit, draft: { ...draft, ...patch } });
  const add = (option: EditorDescriptor) => change({ descriptors: [...descriptors, option] });
  const presets = DESCRIPTOR_PRESETS_BY_KIND[driver] ?? [];
  const sources = catalog.builtIns.filter((model) =>
    model.capabilities?.optionDescriptors?.some(
      (option) =>
        !(option.id === "contextWindow" && driver === "claudeAgent") &&
        (option.type === "boolean" ||
          option.options.some((choice) => !option.promptInjectedValues?.includes(choice.id))),
    ),
  );
  const canRemove =
    initial.slug && (!builtIn || catalog.entries.some((entry) => entry.slug === initial.slug));
  const dirty = draft !== initial || remove;
  return (
    <div
      className="grid min-w-0 gap-4"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          onEdit(null);
        }
      }}
    >
      <div className="-mx-1 flex items-center justify-between gap-2">
        <Button type="button" size="xs" variant="ghost" onClick={() => onEdit(null)}>
          <ArrowLeftIcon className="mr-1 size-3.5" />
          {dirty ? "Discard model edit" : "All models"}
        </Button>
        {canRemove && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className={remove || builtIn ? "text-muted-foreground" : "text-destructive"}
            onClick={() => onEdit({ ...edit, remove: !remove })}
          >
            {remove || builtIn ? (
              <RotateCcwIcon className="mr-1 size-3.5" />
            ) : (
              <Trash2Icon className="mr-1 size-3.5" />
            )}
            {remove ? "Undo" : builtIn ? "Reset name" : "Remove model"}
          </Button>
        )}
      </div>
      {remove ? (
        <p className="break-words text-xs" role="status">
          {builtIn ? "Restore the provider name for " : "Remove "}
          <code className="break-all">{initial.slug}</code>
          {builtIn ? " on save." : " from this account on save."}
        </p>
      ) : (
        <>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label className="grid min-w-0 gap-1.5 text-xs font-medium">
              Model ID
              <Input
                value={draft.slug}
                aria-label="Model ID"
                aria-invalid={!!idError}
                aria-describedby={idError}
                autoFocus={!initial.slug}
                readOnly={!!initial.slug}
                placeholder="provider/model"
                className="font-mono text-xs has-read-only:bg-muted/40"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => change({ slug: event.target.value })}
              />
            </label>
            <label className="grid min-w-0 gap-1.5 text-xs font-medium">
              Display name
              <Input
                dir="auto"
                value={draft.name}
                aria-label="Model display name"
                autoFocus={!!initial.slug}
                placeholder={builtIn ? "Use provider name" : draft.slug.trim() || "Optional"}
                onChange={(event) => change({ name: event.target.value })}
              />
            </label>
          </div>
          {builtIn ? (
            <p className="text-xs text-muted-foreground">
              The provider controls this model’s ID and options.
            </p>
          ) : (
            <div className="grid min-w-0 gap-3 border-t border-border/60 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium">Composer options</span>
                {sources.length > 0 && (
                  <SimpleSelect
                    aria-label="Copy options from a built-in model"
                    value=""
                    placeholder="Copy from…"
                    align="end"
                    className="max-w-52"
                    options={sources.map((model) => ({ value: model.slug, label: model.name }))}
                    onValueChange={(slug) => {
                      const source = sources.find((model) => model.slug === slug);
                      if (!source) return;
                      const existing = new Set(descriptors.map((option) => option.id.trim()));
                      change({
                        descriptors: [
                          ...descriptors,
                          ...descriptorsFromCapabilities(source.capabilities, driver).filter(
                            (option) => !existing.has(option.id),
                          ),
                        ],
                      });
                    }}
                  />
                )}
              </div>
              {descriptors.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  Leave this empty to use provider defaults.
                </p>
              )}
              {descriptors.map((option, index) => (
                <ModelOption
                  key={option.key}
                  option={option}
                  index={index}
                  update={(patch) =>
                    change({
                      descriptors: descriptors.map((item) =>
                        item.key === option.key ? { ...item, ...patch } : item,
                      ),
                    })
                  }
                  remove={() =>
                    change({ descriptors: descriptors.filter((item) => item.key !== option.key) })
                  }
                />
              ))}
              <div className="flex flex-wrap gap-1.5">
                {presets
                  .filter((preset) => !descriptors.some((option) => option.id === preset.id))
                  .map((preset) => (
                    <Button
                      key={preset.id}
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => add(descriptorFromPreset(preset))}
                    >
                      <PlusIcon className="mr-1 size-3" />
                      {preset.label}
                    </Button>
                  ))}
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => add(emptyEditorDescriptor())}
                >
                  <PlusIcon className="mr-1 size-3" />
                  Custom option
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
