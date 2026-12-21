import {
  PROVIDER_SECRET_REDACTED,
  type ProviderAccountPatch,
  type SecretProviderId,
  type ServerConfig,
} from "@tabs/contracts";
import { Equal } from "effect";
import {
  CheckIcon,
  LockKeyholeIcon,
  PlusIcon,
  Trash2Icon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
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
import { Switch } from "../ui/switch";
import { SimpleSelect } from "../ui/simple-select";
import { Tabs, TabsList, TabsTrigger } from "../ui/tabs";
import { toastManager } from "../ui/toast";
import { AccountModels } from "./AccountModels";
import {
  accountModelCatalog,
  canEditAccountModels,
  modelChange,
  startModelEdit,
} from "./customModelEditor.logic";
import { ProviderAccentPicker } from "./ProviderAccentPicker";
import {
  ProviderEnvironmentFields,
  environmentRowErrors,
  vaultChoices,
} from "./ProviderEnvironmentDialog";
import {
  accountConfigError,
  accountFields,
  clearedCredentials,
  editAccount,
  editableAccount,
  type AccountField,
  type EditableAccount,
} from "./providerAccountEdit";
import { environmentFromRows, rowsFromEnvironment } from "./providerEnvironment.logic";
import { managedProviderFields } from "./providerSettings.shared";
import { bindProviderSetup, type ProviderSetupBinding } from "./providerSetupConnection";

type ModelShortcut = "list" | "new" | { slug: string };
type Draft = { owner: ProviderSetupBinding; snapshot: ServerConfig; account: EditableAccount };

export function ProviderAccountEditButton({
  config,
  id,
  driver,
  name,
  onConfig,
  compact = false,
  models,
}: {
  config: ServerConfig | null;
  id: string;
  driver: string;
  name: string;
  onConfig: (config: ServerConfig) => void;
  compact?: boolean;
  models?: ModelShortcut;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState(false);
  const generation = useRef(0);
  const machine = config?.environment.environmentId;
  const explicit = !!config && Object.hasOwn(config.settings.providerInstances, id);
  useEffect(() => {
    setDraft(null);
    setPending(false);
    return () => {
      generation.current++;
    };
  }, [machine, id, driver, config?.canManageProviders, explicit]);
  const modelLabel = models === "list" ? "Manage models" : models === "new" ? "Add model" : "Edit";
  const open = async () => {
    const owner = config && bindProviderSetup(config);
    const attempt = ++generation.current;
    setPending(true);
    try {
      if (!owner) throw new Error();
      const snapshot = await owner.read();
      if (attempt !== generation.current || !owner.current()) return;
      const account = editableAccount(snapshot, id, driver);
      if (!account || (account.target === "instance") !== explicit) throw new Error();
      setDraft({ owner, snapshot, account });
    } catch {
      if (attempt === generation.current)
        toastManager.add({
          type: "error",
          title: "Could not open this account",
          description: "Reconnect or update the selected server and try again.",
        });
    } finally {
      if (attempt === generation.current) setPending(false);
    }
  };
  return (
    <>
      <Button
        size="xs"
        variant={compact ? "ghost" : "outline"}
        type="button"
        disabled={pending || !config?.canManageProviders}
        aria-label={
          models
            ? typeof models === "object"
              ? "Edit model " + models.slug
              : modelLabel + " for " + name
            : "Edit " + name
        }
        onClick={() => void open()}
      >
        {!compact &&
          (models === "new" ? (
            <PlusIcon className="mr-1.5 size-3.5" aria-hidden />
          ) : (
            <SlidersHorizontalIcon className="mr-1.5 size-3.5" aria-hidden />
          ))}
        {pending ? "Opening…" : models ? modelLabel : compact ? "Edit" : "Edit settings"}
      </Button>
      {draft && config?.canManageProviders && draft.owner.id === machine && (
        <ProviderAccountEditor
          {...draft}
          models={models}
          name={name}
          onClose={() => setDraft(null)}
          onConfig={onConfig}
        />
      )}
    </>
  );
}

export function CredentialControl({
  field,
  value,
  original,
  vaults,
  update,
}: {
  field: Pick<AccountField, "references" | "title">;
  value: unknown;
  original: unknown;
  vaults: ServerConfig["settings"]["secretProviders"];
  update: (value: unknown) => void;
}) {
  const sources = field.references ? vaultChoices(vaults) : [];
  const ref =
    value && typeof value === "object" && "provider" in value && "reference" in value
      ? (value as { provider: SecretProviderId; reference: string })
      : undefined;
  const kept = !!original && value === original;
  const removing = !!original && value === null;
  if (kept || removing)
    return (
      <div className="flex flex-wrap items-center gap-1">
        <p className="mr-auto min-w-0 break-all text-xs text-muted-foreground">
          {removing
            ? "Removed on save"
            : ref
              ? (vaults[ref.provider]?.label ?? ref.provider) + " · " + ref.reference
              : "Saved on this machine"}
        </p>
        {kept && (
          <Button type="button" size="xs" variant="outline" onClick={() => update("")}>
            Replace
          </Button>
        )}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => update(removing ? original : null)}
        >
          {removing ? "Undo" : "Remove"}
        </Button>
      </div>
    );
  return (
    <div className="grid gap-2">
      {sources.length > 0 && (
        <SimpleSelect
          aria-label={field.title + " source"}
          className="w-full"
          value={ref ? "vault-" + ref.provider : "local"}
          options={[{ value: "local", label: "Save on this machine" }, ...sources]}
          onValueChange={(source) =>
            update(
              source === "local"
                ? ""
                : { provider: source.slice(6) as SecretProviderId, reference: "" },
            )
          }
        />
      )}
      {ref ? (
        <Input
          aria-label={field.title + " reference"}
          placeholder="op://vault/item/field"
          value={ref.reference}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => update({ ...ref, reference: event.target.value })}
        />
      ) : (
        <Input
          type="password"
          aria-label={field.title}
          autoComplete="off"
          spellCheck={false}
          maxLength={8192}
          placeholder={"Enter " + field.title}
          value={typeof value === "string" && value !== PROVIDER_SECRET_REDACTED ? value : ""}
          onChange={(event) => update(event.target.value)}
        />
      )}
      {!!original && (
        <Button
          className="justify-self-start"
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => update(original)}
        >
          Keep saved value
        </Button>
      )}
    </div>
  );
}

export function ProviderAccountEditor({
  owner,
  snapshot,
  account,
  name,
  onConfig,
  onClose,
  models,
}: Draft & {
  models?: ModelShortcut | undefined;
  name: string;
  onConfig: (next: ServerConfig) => void;
  onClose: () => void;
}) {
  const { instance, driver, instanceId, target } = account;
  const named = target === "instance";
  const machine = owner.primary ? "This machine" : snapshot.environment.label;
  const [enabled, setEnabled] = useState(instance.enabled === true);
  const [displayName, setDisplayName] = useState(instance.displayName ?? "");
  const [accent, setAccent] = useState<string | null>(instance.accentColor ?? null);
  const [patch, setPatch] = useState<Record<string, unknown>>({});
  const [initialRows] = useState(() => rowsFromEnvironment(instance.environment ?? []));
  const [rows, setRows] = useState(initialRows);
  const locked = managedProviderFields(snapshot.managedPolicy, driver);
  const live = snapshot.providers?.find((provider) => provider.instanceId === instanceId);
  const canEditModels = canEditAccountModels(
    driver,
    account.config,
    locked,
    live?.auth.subscriptionSharing,
  );
  const [catalog] = useState(() =>
    accountModelCatalog(live?.models ?? [], account.config.customModels),
  );
  const [modelEdit, setModelEdit] = useState(() =>
    !canEditModels || !models || models === "list"
      ? null
      : startModelEdit(catalog, models === "new" ? "" : models.slug),
  );
  const [section, setSection] = useState(models && canEditModels ? "models" : "connection");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [lost, setLost] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const unsubscribe = owner.onDisconnect?.(() => setLost(true));
    return () => {
      mounted.current = false;
      unsubscribe?.();
    };
  }, [owner]);
  const allManaged = locked.includes("environment");
  const managed = (key: string) =>
    allManaged ||
    locked.some((field) => field.toUpperCase() === "ENVIRONMENT." + key.toUpperCase());
  const vaults = snapshot.settings.secretProviders;
  const rowErrors = environmentRowErrors(rows, initialRows, vaults, managed);
  const environment = environmentFromRows(rows, undefined, instance.environment);
  const after = { ...account.config, ...patch };
  const fields = accountFields(driver, { ...after, apiKey: after.apiKey || account.config.apiKey });
  const resets = clearedCredentials(driver, account.config, after);
  const update = (key: string, value: unknown) => {
    if (!conflict) setError("");
    setPatch((previous) => {
      const next = { ...previous };
      if (
        Equal.equals(account.config[key], value) ||
        (value === null && account.config[key] === undefined)
      )
        delete next[key];
      else next[key] = value;
      return next;
    });
  };
  const modelErrorId = useId();
  const modelPatch = modelChange(catalog, modelEdit);
  const configPatch =
    modelPatch.customModels && !Equal.equals(account.config.customModels, modelPatch.customModels)
      ? { ...patch, customModels: modelPatch.customModels }
      : patch;
  const changes: ProviderAccountPatch = {
    ...(!named && !owner.primary && enabled !== instance.enabled ? { enabled } : {}),
    ...(named && displayName.trim() !== (instance.displayName ?? "")
      ? { displayName: displayName.trim() || null }
      : {}),
    ...(named && accent !== (instance.accentColor ?? null) ? { accentColor: accent } : {}),
    ...(named && rows !== initialRows && !Equal.equals(environment, instance.environment ?? [])
      ? { environment: environment.filter((row) => !managed(row.name)) }
      : {}),
    ...(Object.keys(configPatch).length ? { config: configPatch } : {}),
  };
  const invalid = accountConfigError(snapshot, account, patch);
  const replacementMissing = fields.some(
    (field) =>
      field.control === "password" &&
      account.config[field.key] &&
      typeof patch[field.key] === "string" &&
      !String(patch[field.key]).trim(),
  );
  const disconnected = lost || !owner.current();
  const canSave =
    !busy &&
    !disconnected &&
    !conflict &&
    !invalid &&
    !modelPatch.error &&
    !replacementMissing &&
    !rowErrors.some(Boolean) &&
    Object.keys(changes).length > 0;
  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    setError("");
    try {
      const fresh = await owner.read();
      if (!mounted.current || !owner.current()) return;
      if (fresh.providerAccountVersions?.[instanceId] !== account.version) {
        setConflict(true);
        setError("This account changed elsewhere. Reopen it to see the latest settings.");
        return;
      }
      await owner.server().mutateProviderInstance(editAccount(account, changes));
      if (!mounted.current || !owner.current()) return;
      const next = await owner.read();
      if (mounted.current && owner.current()) {
        onConfig(next);
        onClose();
      }
    } catch {
      setError("Could not confirm this change. Reopen the account and check its settings.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const args = Array.isArray(after.commandArgs) ? (after.commandArgs as string[]) : [];
  const localAcp = driver === "acpRegistry" && after.source === "local";
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogPopup className="max-w-lg" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle className="truncate pr-8">Edit {name}</DialogTitle>
          <DialogDescription className="truncate">
            {machine} · {instanceId}
          </DialogDescription>
          {(named || canEditModels) && (
            <Tabs value={section} onValueChange={setSection} className="pt-2">
              <TabsList className="h-8">
                <TabsTrigger className="text-xs" value="connection">
                  Connection
                </TabsTrigger>
                {named && (
                  <TabsTrigger className="text-xs" value="variables">
                    Variables{rows.length ? " · " + rows.length : ""}
                    {rowErrors.some(Boolean) ? " !" : ""}
                  </TabsTrigger>
                )}
                {canEditModels && (
                  <TabsTrigger className="text-xs" value="models">
                    Models{modelPatch.error && section !== "models" ? " !" : ""}
                  </TabsTrigger>
                )}
              </TabsList>
            </Tabs>
          )}
        </DialogHeader>
        <DialogPanel className="pt-3">
          <fieldset
            disabled={busy || disconnected || conflict}
            className="grid min-w-0 gap-4"
            onKeyDown={(event) => {
              if (
                (section !== "models" ||
                  (modelEdit &&
                    Object.keys(changes).length === 1 &&
                    !Object.keys(patch).length &&
                    modelPatch.customModels)) &&
                !event.defaultPrevented &&
                !event.repeat &&
                event.key === "Enter" &&
                !event.nativeEvent.isComposing &&
                event.target instanceof HTMLInputElement
              ) {
                event.preventDefault();
                void save();
              }
            }}
          >
            {section === "models" ? (
              <AccountModels
                driver={driver}
                catalog={catalog}
                edit={modelEdit}
                idError={
                  modelPatch.invalidId &&
                  modelEdit?.draft !== modelEdit?.initial &&
                  !conflict &&
                  !disconnected
                    ? modelErrorId
                    : undefined
                }
                onEdit={(edit) => {
                  if (!conflict) setError("");
                  setModelEdit(edit);
                }}
              />
            ) : section === "variables" ? (
              <ProviderEnvironmentFields
                rows={rows}
                errors={rowErrors}
                vaults={vaults}
                managed={managed}
                locked={allManaged}
                onChange={setRows}
              />
            ) : (
              <>
                {!named && !owner.primary && (
                  <label className="flex items-center justify-between text-xs font-medium">
                    Enable {name}
                    <Switch
                      aria-label={"Enable " + name}
                      checked={enabled}
                      onCheckedChange={setEnabled}
                    />
                  </label>
                )}
                {named && (
                  <div className="flex flex-wrap items-end gap-3 border-b border-border/60 pb-4">
                    <label className="grid min-w-32 flex-1 gap-1.5 text-xs font-medium">
                      Account name
                      <Input
                        aria-label="Account name"
                        maxLength={128}
                        value={displayName}
                        placeholder={instanceId}
                        onChange={(event) => setDisplayName(event.target.value)}
                      />
                    </label>
                    <div className="pb-2.5">
                      <ProviderAccentPicker
                        name={name}
                        value={accent ?? undefined}
                        onChange={setAccent}
                      />
                    </div>
                  </div>
                )}
                {driver === "codex" && after.setupMode === "managed" && (
                  <p className="text-xs text-muted-foreground">
                    Manage ChatGPT to change your sign-in or use an existing CLI.
                  </p>
                )}
                {driver === "acpRegistry" && !localAcp && (
                  <p className="break-all text-xs text-muted-foreground">
                    ACP Registry · {String(after.agentId ?? instanceId)}
                  </p>
                )}
                {fields.map((field) => {
                  const { key, title } = field;
                  const value = after[key];
                  const isLocked = locked.includes("config." + key);
                  return (
                    <div key={key} className="grid min-w-0 gap-1.5">
                      <div className="flex items-center gap-1.5 text-xs font-medium">
                        {title}
                        {isLocked && <LockKeyholeIcon aria-label="Managed" className="size-3.5" />}
                      </div>
                      {isLocked ? (
                        <p className="text-xs text-muted-foreground">
                          Managed by {snapshot.managedPolicy?.organization}
                        </p>
                      ) : field.control === "password" ? (
                        <CredentialControl
                          field={field}
                          value={value}
                          original={account.config[key]}
                          vaults={vaults}
                          update={(next) => update(key, next)}
                        />
                      ) : field.options ? (
                        <SimpleSelect
                          value={String(value ?? field.options[0]?.value ?? "")}
                          options={field.options}
                          aria-label={title}
                          onValueChange={(choice) => update(key, choice)}
                          className="w-full"
                        />
                      ) : (
                        <Input
                          aria-label={title}
                          placeholder={field.placeholder}
                          spellCheck={false}
                          autoComplete="off"
                          value={typeof value === "string" ? value : ""}
                          onChange={(e) =>
                            update(
                              key,
                              e.target.value || (field.clearWhenEmpty === "persist" ? "" : null),
                            )
                          }
                        />
                      )}
                      {!isLocked && field.description && field.control !== "password" && (
                        <p className="text-xs text-muted-foreground">{field.description}</p>
                      )}
                    </div>
                  );
                })}
                {localAcp && !locked.includes("config.commandArgs") && (
                  <div className="grid gap-2">
                    <div className="flex items-center justify-between gap-2 text-xs font-medium">
                      Arguments
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => update("commandArgs", [...args, ""])}
                      >
                        <PlusIcon className="mr-1 size-3.5" />
                        Add argument
                      </Button>
                    </div>
                    {args.map((arg, index) => (
                      <div key={index} className="flex items-center gap-1">
                        <Input
                          aria-label={"Argument " + (index + 1)}
                          value={arg}
                          className="font-mono text-xs"
                          spellCheck={false}
                          autoComplete="off"
                          onChange={(event) =>
                            update(
                              "commandArgs",
                              args.map((value, i) => (i === index ? event.target.value : value)),
                            )
                          }
                        />
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={"Remove argument " + (index + 1)}
                          onClick={() =>
                            update(
                              "commandArgs",
                              args.filter((_, i) => i !== index),
                            )
                          }
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      </div>
                    ))}
                    <p className="text-xs text-muted-foreground">
                      One argument per row, including any spaces.
                    </p>
                  </div>
                )}
                {!!resets.length && (
                  <p className="text-xs text-muted-foreground" role="status">
                    Changing the destination clears its saved credential. Enter a replacement to use
                    the new address.
                  </p>
                )}
              </>
            )}
          </fieldset>
        </DialogPanel>
        <DialogFooter variant="bare">
          {modelPatch.error &&
            (modelEdit?.draft !== modelEdit?.initial || section !== "models") &&
            !conflict &&
            !disconnected && (
              <p id={modelErrorId} role="alert" className="mr-auto w-full text-xs text-destructive">
                {section === "models" ? modelPatch.error : "Finish or discard your edit in Models."}
              </p>
            )}
          {(disconnected || invalid || error || replacementMissing) && (
            <p role="alert" className="mr-auto w-full text-xs text-foreground">
              {disconnected
                ? "Connection changed. Reopen this account to continue."
                : invalid || error || "Enter a replacement or keep the saved value."}
            </p>
          )}
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" disabled={!canSave} onClick={() => void save()}>
            <CheckIcon className="mr-1 size-3.5" />
            {busy ? "Saving…" : "Save changes"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
