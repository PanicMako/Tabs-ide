import { managedProviderFields } from "./providerSettings.shared";
import {
  ProviderInstanceId,
  type ManagedPolicySummary,
  type ProviderInstanceConfig,
  type SecretProviderId,
} from "@tabs/contracts";
import { builtInSecretProviderDefinitions } from "@tabs/shared/secretProviders/registry";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useSettings } from "../../hooks/useSettings";
import { ensureNativeApi } from "~/nativeApi";
import { refreshServerConfig } from "~/state/settings";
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
import "../dialog-parts.css";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import {
  environmentFromRows,
  newEnvironmentRow,
  rowError,
  rowsFromEnvironment,
  type EnvironmentRow,
} from "./providerEnvironment.logic";

const ONE_PASSWORD_KIND = "one_password";

/**
 * Edits the environment variables a provider instance starts with. A value is typed in, or read
 * from a secret provider by reference so the secret never lands in settings.
 */
export function ProviderEnvironmentDialog(props: {
  readonly instanceId: string;
  readonly instance: ProviderInstanceConfig;
  readonly managedPolicy?: ManagedPolicySummary | undefined;
  readonly onClose: () => void;
}) {
  const secretProviders = useSettings((settings) => settings.secretProviders) ?? {};
  const providerIds = Object.keys(secretProviders) as Array<SecretProviderId>;
  const firstProvider = providerIds[0];
  const definition = builtInSecretProviderDefinitions.find(ONE_PASSWORD_KIND);
  const isReference = (value: string) => definition?.isReference(value) === true;
  const fields = managedProviderFields(props.managedPolicy, props.instance.driver);
  const allManaged = fields.includes("environment");
  const isManaged = (name: string) => allManaged || fields.includes(`environment.${name}`);
  const previous = props.instance.environment ?? [];
  const [initialRows] = useState(() => rowsFromEnvironment(previous));
  const [rows, setRows] = useState<ReadonlyArray<EnvironmentRow>>(initialRows);
  const managedRowIds = new Set(
    initialRows.filter(({ name }) => isManaged(name)).map(({ id }) => id),
  );
  const [saving, setSaving] = useState(false);

  const update = (id: string, patch: Partial<EnvironmentRow>) =>
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  const errors = rows.map((row) =>
    managedRowIds.has(row.id)
      ? null
      : isManaged(row.name.trim())
        ? `Managed by ${props.managedPolicy?.organization}.`
        : rowError(rows, row, isReference, firstProvider !== undefined),
  );
  const invalid = errors.some((error) => error !== null);

  const save = async () => {
    if (allManaged || invalid || saving) return;
    setSaving(true);
    try {
      await ensureNativeApi().server.mutateProviderInstance({
        operation: "upsert",
        instanceId: ProviderInstanceId.make(props.instanceId),
        instance: {
          ...props.instance,
          environment: environmentFromRows(rows, firstProvider, previous),
        },
      });
      await refreshServerConfig();
      props.onClose();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not save variables",
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Environment variables</DialogTitle>
          <DialogDescription>
            {allManaged ? (
              `Managed by ${props.managedPolicy?.organization}.`
            ) : (
              <>
                Set for this agent when it starts. Paste an{" "}
                <code className="dlg-mono">op://vault/item/field</code> reference to read a value
                from your secret provider instead of storing it.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="grid gap-0">
            {rows.length === 0 ? (
              <div className="dlg-state">
                <p className="dlg-state-title">No variables yet</p>
                <p className="dlg-state-line">
                  {allManaged
                    ? "Your organization sets this agent's environment."
                    : "Add a variable, or paste a secret reference to keep the value out of settings."}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-[11rem_minmax(0,1fr)] gap-2 pb-2 dlg-label">
                <span>Name</span>
                <span>Value or secret reference</span>
              </div>
            )}
            {rows.map((row, index) =>
              managedRowIds.has(row.id) ? (
                <p key={row.id} className="dlg-row break-all text-xs">
                  <code className="dlg-mono">
                    {row.name}={row.value}
                  </code>
                  {!allManaged ? (
                    <span className="ml-2 text-muted-foreground">
                      Managed by {props.managedPolicy?.organization}
                    </span>
                  ) : null}
                </p>
              ) : (
                <div
                  key={row.id}
                  className="grid gap-1 border-t border-border/50 py-2.5 last:border-b"
                >
                  <div className="flex items-center gap-2">
                    <Input
                      aria-label="Variable name"
                      className="w-44 font-mono text-xs shrink-0"
                      placeholder="NAME"
                      autoComplete="off"
                      value={row.name}
                      onChange={(event) => update(row.id, { name: event.target.value })}
                    />
                    {row.secret !== "" || row.value === "" ? (
                      <Input
                        aria-label="Secret reference"
                        className="min-w-0 flex-1 font-mono text-xs"
                        placeholder={definition?.referencePlaceholder ?? "op://vault/item/field"}
                        autoComplete="off"
                        value={row.secret}
                        onChange={(event) => update(row.id, { secret: event.target.value })}
                      />
                    ) : null}
                    {row.secret === "" ? (
                      <Input
                        aria-label="Variable value"
                        className="min-w-0 flex-1 font-mono text-xs"
                        type={row.sensitive ? "password" : "text"}
                        placeholder="Value"
                        autoComplete="off"
                        value={row.value}
                        onChange={(event) => update(row.id, { value: event.target.value })}
                      />
                    ) : null}
                    <Switch
                      aria-label="Hide value"
                      checked={row.sensitive}
                      onCheckedChange={(checked) => update(row.id, { sensitive: checked })}
                    />
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Remove variable"
                      onClick={() => setRows((current) => current.filter((r) => r.id !== row.id))}
                    >
                      <Trash2Icon className="size-3.5" />
                    </Button>
                  </div>
                  {errors[index] ? (
                    <p className="text-xs text-destructive-foreground">{errors[index]}</p>
                  ) : null}
                </div>
              ),
            )}
            {!allManaged ? (
              <div className="pt-3">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setRows((current) => [...current, newEnvironmentRow()])}
                >
                  <PlusIcon className="mr-1.5 size-3.5" />
                  Add variable
                </Button>
              </div>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button variant="outline" onClick={props.onClose}>
            {allManaged ? "Close" : "Cancel"}
          </Button>
          {allManaged ? null : (
            <Button onClick={() => void save()} disabled={invalid || saving}>
              Save
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
