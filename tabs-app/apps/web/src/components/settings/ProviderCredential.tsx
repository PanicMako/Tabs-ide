import {
  PROVIDER_SECRET_REDACTED,
  providerCredentialDestination,
  providerCredentialFields,
  type ServerConfig,
} from "@tabs/contracts";
import { KeyRoundIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { editableAccount, editAccount, type EditableAccount } from "./providerAccountEdit";
import { managedProviderFields } from "./providerSettings.shared";
import { bindProviderSetup, type ProviderSetupBinding } from "./providerSetupConnection";

type Driver = "openrouter" | "copilot" | "droid";

/** A password never goes into the optimistic settings cache, an unmount
 * flush or a retry queue. Only an explicit submit can send the value. */
export function ProviderCredential({
  driver,
  name,
  config,
  onConfig,
}: {
  driver: Driver;
  name: string;
  config: ServerConfig | null;
  onConfig: (config: ServerConfig) => void;
}) {
  const field = driver === "copilot" ? "token" : "apiKey";
  const label = driver === "copilot" ? "GitHub token" : "API key";
  const settings = config?.settings.providers[driver];
  const value = settings && ("token" in settings ? settings.token : settings.apiKey);
  const definition = providerCredentialFields.get(driver)!.find((f) => f.key === field)!;
  const destination = providerCredentialDestination(definition, settings ?? {});
  const [draft, setDraft] = useState<{
    owner: ProviderSetupBinding;
    destination: string;
    account: EditableAccount;
    remove: boolean;
  } | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const canEdit =
    config?.canManageProviders === true &&
    !Object.hasOwn(config.settings.providerInstances, driver) &&
    !managedProviderFields(config.managedPolicy, driver).includes("config." + field);
  const start = async (remove: boolean) => {
    if (!config || !canEdit) return;
    const owner = bindProviderSetup(config);
    if (!owner?.primary || !owner.current()) {
      setError(true);
      return;
    }
    setError(false);
    setBusy(true);
    try {
      const fresh = await owner.read();
      const account = editableAccount(fresh, driver, driver);
      if (
        !owner.current() ||
        account?.target !== "default" ||
        providerCredentialDestination(definition, account.config) !== destination ||
        !account.config[field] !== !value
      )
        throw new Error();
      setDraft({ owner, remove, destination, account });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!draft || busy || !canEdit) return;
    const { owner, remove } = draft;
    const next = remove ? "" : input.current?.value.trim();
    if (!remove && (!next || next === PROVIDER_SECRET_REDACTED)) return;
    setBusy(true);
    setError(false);
    try {
      const current = await owner.read();
      if (
        !owner.current() ||
        config?.environment.environmentId !== owner.id ||
        current.providerAccountVersions?.[draft.account.instanceId] !== draft.account.version ||
        Object.hasOwn(current.settings.providerInstances, driver) ||
        providerCredentialDestination(definition, current.settings.providers[driver]) !==
          draft.destination
      )
        throw new Error("Account changed");
      await owner
        .server()
        .mutateProviderInstance(editAccount(draft.account, { config: { [field]: next } }));
      if (!owner.current()) throw new Error("Connection changed");
      onConfig(await owner.read());
      setDraft(null);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-2 border-t border-border/60 px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex items-center gap-1.5 text-xs font-medium">
            <KeyRoundIcon className="size-3.5 text-muted-foreground" aria-hidden />
            {label}
          </div>
          <p className="break-all text-xs text-muted-foreground">
            {typeof value === "object"
              ? "Read from " + value.reference
              : value
                ? "Saved on this machine"
                : "No saved " + label}
          </p>
        </div>
        {!draft && canEdit && (
          <div className="flex items-center gap-1">
            {value && (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => void start(true)}
              >
                Remove
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void start(false)}
            >
              {value ? "Replace" : "Add"} {field === "token" ? "token" : "key"}
            </Button>
          </div>
        )}
      </div>
      {draft && (
        <form
          autoComplete="off"
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {draft.remove ? (
            <p className="flex-1 text-xs">
              Remove this {label} from {name}?
            </p>
          ) : (
            <Input
              ref={input}
              aria-label={name + " " + label}
              type="password"
              className="min-w-36 flex-1"
              required
              autoFocus
              autoComplete="off"
              spellCheck={false}
              maxLength={8192}
              placeholder={"Enter " + label}
              disabled={busy}
            />
          )}
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setDraft(null);
              setError(false);
            }}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            size="xs"
            variant={draft.remove ? "destructive" : "default"}
            disabled={busy || !canEdit}
          >
            {draft.remove ? "Confirm removal" : busy ? "Saving…" : "Save"}
          </Button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-xs text-foreground">
          Could not confirm this change. Check the connection and reopen the account.
        </p>
      )}
    </div>
  );
}
