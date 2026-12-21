import { ProviderInstanceId, type ServerConfig, type ServerProvider } from "@tabs/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { isElectron } from "../../env";
import { serverQueryKeys } from "../../lib/serverReactQuery";
import { CodexAccountDialog } from "../settings/CodexAccountDialog";
import { ProviderAccountDialog, supportsProviderSignIn } from "../settings/ProviderAccountDialog";
import { managedCodexConfig } from "../settings/codexSetup.logic";
import { AddProviderDialog } from "../settings/AddProviderDialog";
import { providerSetupAccounts } from "../settings/addProvider.logic";
import { bindProviderSetup, canSetUpProvider } from "../settings/providerSetupConnection";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { modelAccountBlock, modelAccountNotice } from "./modelPickerCatalog";

type Created = {
  id: ProviderInstanceId;
  name: string;
  managed?: boolean;
  snapshot?: ServerProvider | undefined;
};

/** The current thread remains untouched until the user picks a model. */
export function ComposerAddProviderDialog(props: {
  config: ServerConfig;
  environmentId: string | undefined;
  onClose: () => void;
  onBrowse: (instanceId: ProviderInstanceId) => void;
}) {
  const queryClient = useQueryClient();
  const [connection] = useState(() =>
    canSetUpProvider(props.config, props.environmentId) ? bindProviderSetup(props.config) : null,
  );
  const [disconnected, setDisconnected] = useState(!connection);
  const [created, setCreated] = useState<Created | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    const off = connection?.onDisconnect?.(() => setDisconnected(true));
    return () => {
      mounted.current = false;
      off?.();
    };
  }, [connection]);

  const owner = props.config.environment;
  const machine = connection?.primary && isElectron ? "This machine" : owner.label;
  const openChanged = (open: boolean) => {
    if (!open) props.onClose();
  };
  const unavailable =
    disconnected ||
    !connection?.current() ||
    connection.id !== owner.environmentId ||
    props.config.canManageProviders !== true;

  const check = async (account: Created, refresh: boolean) => {
    if (!connection || checking) return;
    setChecking(true);
    setError(false);
    try {
      if (refresh) await connection.server().refreshProviders({ instanceId: account.id });
      const config = await connection.read();
      if (!mounted.current) return;
      queryClient.setQueryData(serverQueryKeys.config(props.environmentId), config);
      setCreated({
        ...account,
        snapshot: config.providers.find((p) => p.instanceId === account.id),
      });
    } catch {
      if (!connection.current()) setDisconnected(true);
      else setError(true);
    } finally {
      setChecking(false);
    }
  };

  if (!unavailable && connection && !created) {
    return (
      <AddProviderDialog
        open
        managedPolicy={props.config.managedPolicy}
        environmentLabel={machine}
        canConnectChatGpt={!!connection.setup}
        getRegistry={connection.server}
        onOpenChange={openChanged}
        {...providerSetupAccounts(props.config.settings.providerInstances, props.config.providers)}
        onCreate={async (id, instance) => {
          const instanceId = ProviderInstanceId.make(id);
          // Revalidate the owner and grant before writing. The server also checks
          // permissions and atomically rejects an ID claimed from another device.
          await connection.read();
          if (!mounted.current) return false;
          await connection
            .server()
            .mutateProviderInstance({ operation: "create", instanceId, instance });
          if (!mounted.current || !connection.current()) return false;
          const account = {
            id: instanceId,
            name: instance.displayName ?? id,
            managed: instance.driver === "codex" && managedCodexConfig(instance.config),
          };
          setCreated(account);
          if (!account.managed) await check(account, false);
          return true;
        }}
      />
    );
  }
  if (!unavailable && connection && created?.managed) {
    return (
      <CodexAccountDialog
        key={created.id}
        connection={connection}
        name={created.name}
        machine={machine}
        instanceId={created.id}
        onClose={props.onClose}
        onBrowse={props.onBrowse}
        onConfig={(next) =>
          queryClient.setQueryData(serverQueryKeys.config(props.environmentId), next)
        }
      />
    );
  }
  if (
    !unavailable &&
    !error &&
    !checking &&
    connection?.setup &&
    created?.snapshot &&
    supportsProviderSignIn(created.snapshot)
  ) {
    return (
      <ProviderAccountDialog
        key={created.id}
        driver={created.snapshot.driver}
        connection={connection}
        name={created.name}
        machine={machine}
        instanceId={created.id}
        onClose={props.onClose}
        onBrowse={props.onBrowse}
        onConfig={(next) =>
          queryClient.setQueryData(serverQueryKeys.config(props.environmentId), next)
        }
      />
    );
  }
  const ready =
    created?.snapshot && !modelAccountBlock(created.snapshot) && created.snapshot.models.length > 0;
  const status = error
    ? "Could not check the account. Try again."
    : checking
      ? "Checking the account…"
      : created?.snapshot
        ? (modelAccountNotice(created.snapshot) ??
          (ready ? "Choose a model when you’re ready to switch." : "No models are available yet."))
        : "The provider is starting. Check again in a moment.";
  return (
    <Dialog open onOpenChange={openChanged}>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {unavailable ? (
              "Account setup unavailable"
            ) : (
              <>
                <bdi>{created?.name}</bdi> added
              </>
            )}
          </DialogTitle>
          <DialogDescription>
            <bdi>{machine}</bdi>
            {" · "}
            <span role="status">
              {unavailable
                ? "The connection or permissions changed. Reopen setup to check this machine."
                : status}
            </span>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            Done
          </Button>
          {!unavailable && created ? (
            ready && !error ? (
              <Button
                onClick={() => {
                  if (connection?.current()) props.onBrowse(created.id);
                  else setDisconnected(true);
                }}
              >
                Choose model
              </Button>
            ) : (
              <Button disabled={checking} onClick={() => void check(created, true)}>
                Check again
              </Button>
            )
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
