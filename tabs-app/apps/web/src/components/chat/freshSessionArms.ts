import { useAtomValue } from "@effect/atom-react";
import { Atom } from "@tabs/client-runtime/state";
import { appAtomRegistry } from "../../state/atomRegistry";

const freshSessionArmsAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(Atom.keepAlive);

export function setFreshSessionArmed(threadKey: string, armed: boolean): void {
  const next = new Set(appAtomRegistry.get(freshSessionArmsAtom));
  if (armed) next.add(threadKey);
  else next.delete(threadKey);
  appAtomRegistry.set(freshSessionArmsAtom, next);
}

export function readFreshSessionArmed(threadKey: string): boolean {
  return appAtomRegistry.get(freshSessionArmsAtom).has(threadKey);
}

export function useFreshSessionArmed(threadKey: string): boolean {
  return useAtomValue(freshSessionArmsAtom).has(threadKey);
}
