import { type SecretProviderId, type ServerSettings } from "@tabs/contracts";
import { builtInSecretProviderDefinitions } from "@tabs/shared/secretProviders/registry";
import { LockKeyholeIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SimpleSelect } from "../ui/simple-select";
import { newEnvironmentRow, rowError, type EnvironmentRow } from "./providerEnvironment.logic";

type Vaults = ServerSettings["secretProviders"];

export function vaultChoices(vaults: Vaults) {
  return Object.entries(vaults).flatMap(([id, vault]) =>
    builtInSecretProviderDefinitions.find(vault.kind)
      ? [{ value: "vault-" + id, label: vault.label.trim() || id }]
      : [],
  );
}

export function environmentRowErrors(
  rows: readonly EnvironmentRow[],
  initial: readonly EnvironmentRow[],
  vaults: Vaults,
  managed: (name: string) => boolean,
) {
  return rows.map((row) => {
    const original = initial.find((item) => item.id === row.id);
    if (
      original === row &&
      !rows.some((other) => other.id !== row.id && other.name.trim() === row.name.trim())
    )
      return null;
    if (managed(row.name.trim())) return "This name is managed by your organization.";
    const vault = row.provider && vaults[row.provider];
    const definition = vault && builtInSecretProviderDefinitions.find(vault.kind);
    return rowError(
      rows,
      row,
      (reference) => definition?.isReference(reference) === true,
      !!definition,
    );
  });
}

/** Variables share the account draft, save action and original connection. */
export function ProviderEnvironmentFields({
  rows,
  errors,
  vaults,
  managed,
  locked,
  onChange,
}: {
  rows: readonly EnvironmentRow[];
  errors: readonly (string | null)[];
  vaults: Vaults;
  managed: (name: string) => boolean;
  locked: boolean;
  onChange: (rows: readonly EnvironmentRow[]) => void;
}) {
  const options = vaultChoices(vaults);
  const update = (row: EnvironmentRow, patch: Partial<EnvironmentRow>) =>
    onChange(rows.map((entry) => (entry === row ? { ...row, ...patch } : entry)));
  return (
    <div className="grid gap-3">
      <p className="text-xs text-muted-foreground">
        Variables apply when the agent starts. Private values stay on this machine.
      </p>
      {rows.map((row, index) => {
        if (row.originalName && managed(row.originalName))
          return (
            <div
              key={row.id}
              className="flex items-center gap-2 rounded-xl bg-muted/45 p-3 text-xs"
            >
              <LockKeyholeIcon className="size-3.5" />
              <code className="truncate">{row.originalName}</code>
              <span className="ml-auto text-muted-foreground">Managed</span>
            </div>
          );
        const source = row.provider
          ? "vault-" + row.provider
          : row.stored
            ? "saved"
            : row.sensitive
              ? "private"
              : "plain";
        const vault = row.provider && vaults[row.provider];
        const label = row.name || String(index + 1);
        const saved = row.stored && !row.provider;
        return (
          <div key={row.id} className="grid min-w-0 gap-2 rounded-xl border border-border/70 p-2.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Input
                aria-label={"Variable name " + (index + 1)}
                className="min-w-0 flex-1 font-mono text-xs"
                placeholder="NAME"
                autoComplete="off"
                spellCheck={false}
                maxLength={128}
                aria-invalid={!!errors[index]}
                aria-describedby={errors[index] ? row.id + "-error" : undefined}
                readOnly={row.stored}
                value={row.name}
                onChange={(e) => update(row, { name: e.target.value })}
              />
              <SimpleSelect
                aria-label={"Source for " + label}
                value={source}
                className="max-w-[46%]"
                options={[
                  ...(row.stored ? [{ value: "saved", label: "Saved on machine" }] : []),
                  ...(!row.stored
                    ? [
                        { value: "private", label: "Private" },
                        { value: "plain", label: "Plain text" },
                      ]
                    : []),
                  ...options,
                  ...(row.provider && !vault
                    ? [{ value: source, label: "Unavailable vault", disabled: true }]
                    : []),
                ]}
                onValueChange={(next) => {
                  const provider = next.startsWith("vault-")
                    ? (next.slice(6) as SecretProviderId)
                    : undefined;
                  update(row, {
                    provider,
                    secret: provider && row.provider ? row.secret : "",
                    value: "",
                    sensitive: next !== "plain",
                  });
                }}
              />
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={"Remove variable " + label}
                onClick={() => onChange(rows.filter((item) => item !== row))}
              >
                <Trash2Icon className="size-3.5" />
              </Button>
            </div>
            {row.provider ? (
              <Input
                aria-label={"Secret reference for " + label}
                className="font-mono text-xs"
                autoComplete="off"
                spellCheck={false}
                placeholder="op://vault/item/field"
                value={row.secret}
                onChange={(e) => update(row, { secret: e.target.value })}
              />
            ) : (
              <Input
                aria-label={"Value for " + label}
                className="font-mono text-xs"
                autoComplete="off"
                type={row.sensitive ? "password" : "text"}
                spellCheck={false}
                placeholder={saved ? "Leave blank to keep saved value" : "Value"}
                value={row.value}
                onChange={(e) => update(row, { value: e.target.value })}
              />
            )}
            {errors[index] && (
              <p
                role="alert"
                id={row.id + "-error"}
                className="text-xs text-destructive-foreground"
              >
                {errors[index]}
              </p>
            )}
          </div>
        );
      })}
      {!locked && (
        <Button
          type="button"
          className="justify-self-start"
          variant="outline"
          size="sm"
          onClick={() => onChange([...rows, newEnvironmentRow()])}
        >
          <PlusIcon className="mr-1 size-3.5" />
          Add variable
        </Button>
      )}
    </div>
  );
}
