import { useAtomValue } from "@effect/atom-react";
import { Atom } from "@tabs/client-runtime/state";

import { appAtomRegistry } from "../state/atomRegistry";
import type { SshEnvironmentKind } from "./sshEnvironmentCompatibility";

const environmentKindsAtom = Atom.make<ReadonlyMap<string, SshEnvironmentKind>>(new Map()).pipe(
  Atom.keepAlive,
);

export function environmentKind(environmentId: string | null | undefined): SshEnvironmentKind {
  return appAtomRegistry.get(environmentKindsAtom).get(environmentId ?? "") ?? "tabs";
}

export function useEnvironmentKind(environmentId: string | null | undefined): SshEnvironmentKind {
  return useAtomValue(environmentKindsAtom).get(environmentId ?? "") ?? "tabs";
}

export function rememberEnvironmentKind(environmentId: string, kind: SshEnvironmentKind): void {
  appAtomRegistry.update(environmentKindsAtom, (current) => {
    if (kind === (current.get(environmentId) ?? "tabs")) return current;
    return new Map(current).set(environmentId, kind);
  });
}
