import type { ProviderInstanceId, ServerConfig } from "@tabs/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ProviderSetupBinding } from "./providerSetupConnection";
import type { SignInTarget } from "./useProviderSignIn";

export interface AccountProps {
  connection: ProviderSetupBinding;
  name: string;
  machine: string;
  instanceId: ProviderInstanceId;
  onConfig: (next: ServerConfig) => void;
  onClose: () => void;
  onBrowse?: (id: ProviderInstanceId) => void;
}

export function useProviderAccount(props: AccountProps, resolve: SignInTarget["resolve"]) {
  const { connection, instanceId, onConfig } = props;
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [checking, setChecking] = useState(true);
  const [failed, setFailed] = useState(false);
  const [key, setKey] = useState(0);
  const sequence = useRef(0);
  const publish = useRef(onConfig);
  publish.current = onConfig;
  const check = useCallback(
    async (probe = true) => {
      const id = ++sequence.current;
      setChecking(true);
      setFailed(false);
      try {
        if (probe) await connection.server().refreshProviders({ instanceId });
        let next = await connection.read();
        // Registry reconciliation follows the settings write. Avoid subscribing to an unknown ID.
        if (!probe)
          for (const delay of [150, 350, 750, 1500]) {
            if (id !== sequence.current || resolve(next, instanceId)) break;
            await new Promise<void>((done) => window.setTimeout(done, delay));
            if (id !== sequence.current) return;
            next = await connection.read();
          }
        if (id !== sequence.current) return;
        setConfig(next);
        publish.current(next);
      } catch {
        if (id === sequence.current) setFailed(true);
      } finally {
        if (id === sequence.current) setChecking(false);
      }
    },
    [connection, instanceId, resolve],
  );
  useEffect(() => {
    void check(false);
    return () => {
      sequence.current++;
    };
  }, [check]);
  return {
    config,
    checking,
    failed,
    check,
    key,
    retry: () => {
      setKey((value) => value + 1);
      void check(false);
    },
  };
}
