import {
  isSecretReference,
  type ProviderInstanceId,
  SecretProviderId,
  type SecretProviderConfig,
  type SecretReference,
  type ServerProvider,
  TextGeneratorConfig,
  type TextGeneratorModel,
} from "@tabs/contracts";
import { builtInSecretProviderDefinitions } from "@tabs/shared/secretProviders/registry";
import { createModelSelection } from "@tabs/shared/model";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  BotIcon,
  CheckIcon,
  MoreVertical,
  PlusIcon,
  RefreshCwIcon,
  ServerIcon,
} from "lucide-react";
import { useId, useState } from "react";

import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { ensureNativeApi } from "../../nativeApi";
import {
  checkTextGeneratorConfig,
  nextTextGeneratorId,
  refreshTextGeneratorModels,
  rereadTextGeneratorModels,
  testTextGeneratorModel,
  TEXT_GENERATOR_PRESETS,
  type TextGeneratorPreset,
  textGeneratorBrand,
  textGeneratorDisplayName,
  useTextGenerationTargets,
  useTextGeneratorModels,
} from "../../textGenerators";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { SettingsProviderModelPicker } from "../chat/SettingsProviderModelPicker";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SimpleSelect } from "../ui/simple-select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./SettingsLayout";

const decodeTextGenerator = Schema.decodeUnknownOption(TextGeneratorConfig);
const STORED_VALUE = "__stored__";

type Saved = { readonly id: ProviderInstanceId; readonly config: TextGeneratorConfig };
type Editing = Saved | "new";

/** Rows that list, add, edit, and remove this environment's text generators. */
export function TextGeneratorsSettings({
  providers,
  readOnly = false,
}: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly readOnly?: boolean;
}) {
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [removing, setRemoving] = useState<ProviderInstanceId | null>(null);
  const [viewing, setViewing] = useState<Saved | null>(null);
  const generators = Object.entries(settings.textGenerators) as Array<
    [ProviderInstanceId, TextGeneratorConfig]
  >;
  const removingConfig = removing === null ? undefined : settings.textGenerators[removing];

  return (
    <>
      <SettingsSection
        title="Text generators"
        headerAction={
          !readOnly ? (
            <Button size="xs" variant="outline" onClick={() => setEditing("new")}>
              <PlusIcon className="size-3" aria-hidden />
              Add generator
            </Button>
          ) : null
        }
      >
        {generators.length === 0 ? (
          <SettingsRow
            title="No text generators yet"
            description="Add Ollama or an OpenAI-compatible model API to write thread titles, commit messages, and other short text without starting a coding agent."
          />
        ) : null}
        {generators.map(([id, config]) => {
          const name = textGeneratorDisplayName(config);
          return (
            <SettingsRow
              key={id}
              title={name}
              titleAccessory={
                <ProviderInstanceIcon
                  driverKind={textGeneratorBrand(config)}
                  displayName={name}
                  badgeContent="none"
                />
              }
              description={`${config.enabled ? "" : "Off · "}${config.baseUrl.replace(/^https?:\/\//, "")}`}
              control={
                readOnly ? null : (
                  <div className="flex items-center gap-2">
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={`More actions for ${name}`}
                          />
                        }
                      >
                        <MoreVertical />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        <MenuItem onClick={() => setEditing({ id, config })}>Edit</MenuItem>
                        <MenuItem
                          disabled={!config.enabled}
                          onClick={() => setViewing({ id, config })}
                        >
                          Show models
                        </MenuItem>
                        <MenuItem variant="destructive" onClick={() => setRemoving(id)}>
                          Remove
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                    <Switch
                      checked={config.enabled}
                      onCheckedChange={(enabled) =>
                        updateSettings({ textGenerators: { [id]: { ...config, enabled } } })
                      }
                      aria-label={`Enable ${name}`}
                    />
                  </div>
                )
              }
            />
          );
        })}
      </SettingsSection>
      {editing !== null ? (
        <TextGeneratorWizard
          editing={editing}
          providers={providers}
          onClose={() => setEditing(null)}
          onSave={(id, config) => {
            updateSettings({ textGenerators: { [id]: config } });
            rereadTextGeneratorModels(id, config);
          }}
          newId={(preset) => nextTextGeneratorId(preset.id, settings, providers)}
        />
      ) : null}
      {viewing !== null ? (
        <TextGeneratorModelsDialog saved={viewing} onClose={() => setViewing(null)} />
      ) : null}
      <AlertDialog
        open={removingConfig !== undefined}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Remove {removingConfig ? textGeneratorDisplayName(removingConfig) : ""}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This deletes the API key stored on this environment. Anything set to use this
              generator falls back to the text generation model.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (removing !== null) updateSettings({ textGenerators: { [removing]: null } });
                setRemoving(null);
              }}
            >
              Remove
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}

const TASKS = [
  { key: "textGenerationModelSelection", label: "Thread titles and other generated text" },
  {
    key: "sourceControlWriterModelSelection",
    label: "Commit messages, pull requests, and branch names",
  },
] as const;

function TextGeneratorWizard({
  editing,
  providers,
  onClose,
  onSave,
  newId,
}: {
  readonly editing: Editing;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly onClose: () => void;
  readonly onSave: (id: ProviderInstanceId, config: TextGeneratorConfig) => void;
  readonly newId: (preset: TextGeneratorPreset) => ProviderInstanceId;
}) {
  const settings = useSettings();
  const formId = useId();
  const existing = editing === "new" ? null : editing.config;
  const [step, setStep] = useState(0);
  const [preset, setPreset] = useState<TextGeneratorPreset>(TEXT_GENERATOR_PRESETS[0]!);
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? preset.baseUrl);
  const [label, setLabel] = useState(existing?.label ?? "");
  const secretProviders = Object.entries(settings.secretProviders ?? {}) as Array<
    [SecretProviderId, SecretProviderConfig]
  >;
  const [secretProviderId, setSecretProviderId] = useState<SecretProviderId | null>(
    isSecretReference(existing?.apiKey) ? existing.apiKey.provider : null,
  );
  const [keyInput, setKeyInput] = useState(
    isSecretReference(existing?.apiKey) ? existing.apiKey.reference : "",
  );
  const [secretCheckState, setSecretCheckState] = useState<null | {
    readonly status: "checking" | "resolved" | "failed";
    readonly detail?: string;
  }>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [modelCount, setModelCount] = useState(0);
  const [savedId, setSavedId] = useState<ProviderInstanceId | null>(
    editing === "new" ? null : editing.id,
  );

  const storedKey = typeof existing?.apiKey === "string" ? existing.apiKey : "";
  const trimmedKey = keyInput.trim();
  const selectedSecretProvider =
    secretProviderId !== null ? settings.secretProviders[secretProviderId] : undefined;
  const secretDefinition = selectedSecretProvider
    ? builtInSecretProviderDefinitions.find(selectedSecretProvider.kind)
    : undefined;
  const keyValid =
    secretProviderId === null ||
    (trimmedKey.length > 0 && (secretDefinition ? secretDefinition.isReference(trimmedKey) : true));

  const apiKey: string | SecretReference =
    secretProviderId !== null
      ? { provider: secretProviderId, reference: trimmedKey }
      : trimmedKey || storedKey;

  const kind = existing?.kind ?? preset.kind;
  const config = decodeTextGenerator({
    kind,
    ...(label.trim() ? { label: label.trim() } : {}),
    baseUrl: baseUrl.trim(),
    apiKey,
    enabled: existing?.enabled ?? true,
  });
  const keyRequired = existing === null && preset.id !== "custom" && preset.id !== "ollama";
  const showBaseUrl =
    existing === null
      ? preset.id === "custom" || preset.id === "ollama"
      : !["openai", "anthropic", "openrouter"].includes(textGeneratorBrand(existing));
  const canConnect =
    keyValid &&
    Option.isSome(config) &&
    (!keyRequired || (typeof apiKey === "string" ? apiKey !== "" : apiKey.reference !== ""));
  const name = Option.isSome(config) ? textGeneratorDisplayName(config.value) : preset.label;

  const connect = async () => {
    if (!canConnect || checking) return;
    const id = savedId ?? newId(preset);
    setChecking(true);
    setCheckError(null);
    const result = await checkTextGeneratorConfig(id, config.value);
    setChecking(false);
    if ("error" in result) {
      setCheckError(result.error);
      return;
    }
    onSave(id, config.value);
    setSavedId(id);
    setModelCount(result.models.length);
    setStep(1);
  };

  const checkSecret = async () => {
    if (secretProviderId === null || !keyValid) return;
    setSecretCheckState({ status: "checking" });
    try {
      const result = await ensureNativeApi().server.checkSecretSource({
        provider: secretProviderId,
        reference: trimmedKey,
      });
      setSecretCheckState(
        result._tag === "Resolved"
          ? { status: "resolved" }
          : { status: "failed", detail: result.detail },
      );
    } catch {
      setSecretCheckState({ status: "failed", detail: "Could not reach the server." });
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {existing ? `Edit ${textGeneratorDisplayName(existing)}` : "Add a text generator"}
          </DialogTitle>
          <DialogDescription>
            Writes thread titles, commit messages, and other short text without starting a coding
            agent.
          </DialogDescription>
          <div className="flex gap-2 pt-2 text-xs">
            <button
              type="button"
              className={
                step === 0
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }
              onClick={() => setStep(0)}
            >
              1. Connect
            </button>
            <span className="text-muted-foreground">·</span>
            <button
              type="button"
              disabled={savedId === null}
              className={
                step === 1
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground disabled:opacity-50"
              }
              onClick={() => {
                if (savedId !== null) setStep(1);
              }}
            >
              2. Use it
            </button>
          </div>
        </DialogHeader>
        <DialogPanel>
          {step === 0 ? (
            <form
              id={formId}
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void connect();
              }}
            >
              <fieldset disabled={checking} className="contents">
                {existing === null ? (
                  <div className="grid gap-1.5">
                    <span className="text-sm font-medium">Service</span>
                    <div
                      role="radiogroup"
                      aria-label="Service"
                      className="grid grid-cols-2 gap-2 sm:grid-cols-5"
                    >
                      {TEXT_GENERATOR_PRESETS.map((candidate) => {
                        const selected = candidate.id === preset.id;
                        return (
                          <button
                            key={candidate.id}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            className={
                              selected
                                ? "flex flex-col items-center gap-2 rounded-lg border border-primary bg-primary/5 px-2 py-3 text-xs font-medium text-foreground ring-1 ring-primary ring-inset outline-none"
                                : "flex flex-col items-center gap-2 rounded-lg border bg-background px-2 py-3 text-xs text-muted-foreground outline-none hover:bg-accent/50 hover:text-foreground"
                            }
                            onClick={() => {
                              setPreset(candidate);
                              setBaseUrl(candidate.baseUrl);
                              setCheckError(null);
                            }}
                          >
                            {candidate.id === "custom" ? (
                              <ServerIcon className="size-5" aria-hidden />
                            ) : candidate.id === "ollama" ? (
                              <BotIcon className="size-5" aria-hidden />
                            ) : (
                              <ProviderInstanceIcon
                                driverKind={textGeneratorBrand(candidate)}
                                displayName={candidate.label}
                                badgeContent="none"
                              />
                            )}
                            {candidate.id === "custom" ? "Custom" : candidate.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
                {showBaseUrl ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="text-generator-url">Base URL</Label>
                    <Input
                      id="text-generator-url"
                      placeholder="http://localhost:11434/v1"
                      value={baseUrl}
                      onChange={(event) => {
                        setBaseUrl(event.target.value);
                        setCheckError(null);
                      }}
                      spellCheck={false}
                    />
                  </div>
                ) : null}
                <div className="grid gap-1.5">
                  <Label htmlFor="text-generator-key">
                    {keyRequired ? "API key" : "API key (optional)"}
                  </Label>
                  <div className="flex items-center gap-2">
                    {secretProviders.length > 0 ? (
                      <SimpleSelect
                        aria-label="API key source"
                        value={secretProviderId ?? STORED_VALUE}
                        onValueChange={(next) => {
                          setSecretProviderId(
                            next === STORED_VALUE ? null : SecretProviderId.make(next),
                          );
                          setSecretCheckState(null);
                          setCheckError(null);
                        }}
                        options={[
                          { value: STORED_VALUE, label: "Value" },
                          ...secretProviders.map(([id, p]) => ({ value: id, label: p.label })),
                        ]}
                      />
                    ) : null}
                    <Input
                      id="text-generator-key"
                      aria-label="API key"
                      type={secretProviderId === null ? "password" : "text"}
                      autoComplete="off"
                      placeholder={
                        secretProviderId !== null
                          ? (secretDefinition?.referencePlaceholder ?? "op://vault/item/field")
                          : storedKey !== ""
                            ? "Saved on this environment"
                            : "Paste API key"
                      }
                      value={keyInput}
                      onChange={(event) => {
                        setKeyInput(event.target.value);
                        setSecretCheckState(null);
                        setCheckError(null);
                      }}
                    />
                    {secretProviderId !== null ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!keyValid || secretCheckState?.status === "checking"}
                        onClick={() => void checkSecret()}
                      >
                        {secretCheckState?.status === "checking" ? "Checking…" : "Check"}
                      </Button>
                    ) : null}
                  </div>
                  {secretProviderId !== null && !keyValid && trimmedKey.length > 0 ? (
                    <p className="text-xs text-destructive">
                      {secretDefinition?.invalidReferenceMessage ?? "Invalid secret reference."}
                    </p>
                  ) : secretCheckState?.status === "resolved" ? (
                    <p className="text-xs text-muted-foreground">Secret resolved.</p>
                  ) : secretCheckState?.status === "failed" ? (
                    <p className="text-xs text-destructive">{secretCheckState.detail}</p>
                  ) : null}
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="text-generator-label">Name (optional)</Label>
                  <Input
                    id="text-generator-label"
                    placeholder={
                      existing !== null
                        ? textGeneratorDisplayName(existing)
                        : preset.id === "custom"
                          ? "e.g. My local model"
                          : preset.label
                    }
                    value={label}
                    onChange={(event) => setLabel(event.target.value)}
                  />
                </div>
                {checkError ? (
                  <p role="alert" className="text-sm text-destructive">
                    {checkError}
                  </p>
                ) : null}
              </fieldset>
            </form>
          ) : (
            <div className="grid gap-4">
              <p className="text-sm text-muted-foreground">
                {name} is connected and lists {modelCount} {modelCount === 1 ? "model" : "models"}.
                Switch any of these to it, or keep what they use now.
              </p>
              <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-4">
                {TASKS.map((task) => (
                  <TextGenerationTaskPicker
                    key={task.key}
                    providers={providers}
                    settingKey={task.key}
                    label={task.label}
                  />
                ))}
              </div>
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          {step === 0 ? (
            <>
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" form={formId} disabled={!canConnect || checking}>
                {checking ? <Spinner /> : null}
                {checking ? "Connecting" : existing ? "Save and continue" : "Connect"}
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setStep(0)}>
                Back
              </Button>
              <Button autoFocus onClick={onClose}>
                Done
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function TextGenerationTaskPicker({
  providers,
  settingKey,
  label,
}: {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settingKey: (typeof TASKS)[number]["key"];
  readonly label: string;
}) {
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const own = settings[settingKey];
  const selection = own ?? settings.textGenerationModelSelection;
  const targets = useTextGenerationTargets({
    settings,
    providers: providers.filter((provider) => provider.supportsTextGeneration !== false),
    selections: [selection],
  });
  const testable =
    selection !== null && Object.hasOwn(settings.textGenerators, selection.instanceId);
  const testKey = selection ? `${selection.instanceId}:${selection.model}` : "";
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{
    readonly key: string;
    readonly error: string | null;
  } | null>(null);
  const shown = result?.key === testKey ? result : null;
  const test = async () => {
    if (!selection) return;
    setTesting(true);
    const error = await testTextGeneratorModel(selection.instanceId, selection.model);
    setTesting(false);
    setResult({ key: testKey, error });
  };

  if (!selection) return null;

  return (
    <>
      <div className="grid min-w-0 gap-0.5 pe-2">
        <span className="text-sm">{label}</span>
        {shown?.error ? (
          <span role="alert" className="text-xs text-destructive">
            {shown.error}
          </span>
        ) : shown ? (
          <span role="status" className="text-xs text-muted-foreground">
            {selection.model} answered. It works.
          </span>
        ) : own === null ? (
          <span className="text-xs text-muted-foreground">Follows the text generation model</span>
        ) : null}
      </div>
      <div className="justify-self-end">
        <SettingsProviderModelPicker
          activeInstanceId={selection.instanceId}
          model={selection.model}
          instanceEntries={targets.entries}
          modelOptionsByInstance={getCustomModelOptionsByInstance(
            settings,
            targets.providers,
            selection.instanceId,
            selection.model,
          )}
          triggerVariant="outline"
          onInstanceModelChange={(instanceId, model) =>
            updateSettings({ [settingKey]: createModelSelection(instanceId, model) })
          }
        />
      </div>
      <div className="justify-self-end">
        {testable ? (
          <Button
            size="xs"
            variant="outline"
            aria-busy={testing}
            disabled={testing}
            onClick={() => void test()}
          >
            {testing ? <Spinner /> : "Test"}
          </Button>
        ) : null}
      </div>
    </>
  );
}

function TextGeneratorModelList({
  models,
  selected,
  onSelect,
}: {
  readonly models: ReadonlyArray<TextGeneratorModel>;
  readonly selected?: string | null;
  readonly onSelect?: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? models.filter(
        (model) =>
          model.id.toLowerCase().includes(needle) || model.name.toLowerCase().includes(needle),
      )
    : models;
  return (
    <div className="grid gap-2">
      {models.length > 8 ? (
        <Input
          type="text"
          role="searchbox"
          enterKeyHint="search"
          placeholder="Search models"
          aria-label="Search models"
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      ) : null}
      <div className="max-h-80 overflow-y-auto rounded-lg border divide-y divide-border/60">
        {shown.length === 0 ? (
          <p className="px-3 py-2 text-sm text-muted-foreground">No models match.</p>
        ) : (
          <ul role={onSelect ? "listbox" : "list"} aria-label="Models">
            {shown.map((model) => {
              const isSelected = model.id === selected;
              const content = (
                <>
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate">{model.name}</span>
                    {model.name !== model.id ? (
                      <span className="truncate font-mono text-xs text-muted-foreground">
                        {model.id}
                      </span>
                    ) : null}
                  </span>
                  {isSelected ? <CheckIcon className="size-4 shrink-0 text-primary" /> : null}
                </>
              );
              return (
                <li
                  key={model.id}
                  role={onSelect ? "option" : undefined}
                  aria-selected={onSelect ? isSelected : undefined}
                >
                  {onSelect ? (
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                      onClick={() => onSelect(model.id)}
                    >
                      {content}
                    </button>
                  ) : (
                    <div className="flex items-center gap-2 px-3 py-2 text-sm">{content}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

function TextGeneratorModelsDialog({
  saved,
  onClose,
}: {
  readonly saved: Saved;
  readonly onClose: () => void;
}) {
  const name = textGeneratorDisplayName(saved.config);
  const result = useTextGeneratorModels(saved.id, saved.config);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    const outcome = await refreshTextGeneratorModels(saved.id, saved.config);
    setRefreshing(false);
    if ("error" in outcome) {
      toastManager.add({
        type: "error",
        title: `Couldn't load ${name} models`,
        description: outcome.error,
      });
    }
  };
  const models = result.status === "ready" ? result.models : null;
  const error = result.status === "error" ? result.error : undefined;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{name} models</DialogTitle>
          <DialogDescription>
            {models === null
              ? error
                ? "The model list couldn't load."
                : "Loading the model list."
              : `${models.length} ${models.length === 1 ? "model" : "models"} available. Pick one in a text generation model picker.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : models === null ? (
            <Spinner />
          ) : (
            <TextGeneratorModelList models={models} />
          )}
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="outline"
            aria-busy={refreshing}
            disabled={refreshing}
            onClick={() => void refresh()}
          >
            <RefreshCwIcon className={refreshing ? "size-3.5 animate-spin" : "size-3.5"} />
            Refresh
          </Button>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
