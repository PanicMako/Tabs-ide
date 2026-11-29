import { useSyncExternalStore } from "react";
import {
  environmentConfig,
  onEnvironmentApiRegistryEvent,
} from "~/connection/environmentApiRegistry";
import { useServerConfig } from "~/state/settings";
import { ManagedPolicyNotice } from "./ManagedPolicyNotice";

export function PrimaryEnvironmentManagedPolicy() {
  const policy = useServerConfig()?.managedPolicy;
  return policy ? <ManagedPolicyNotice policy={policy} environment /> : null;
}

export function ConnectedEnvironmentManagedPolicy({ environmentId }: { environmentId: string }) {
  const policy = useSyncExternalStore(
    onEnvironmentApiRegistryEvent,
    () => environmentConfig(environmentId)?.managedPolicy,
    () => undefined,
  );
  return policy ? <ManagedPolicyNotice policy={policy} environment /> : null;
}
