import { Atom } from "@tabs/client-runtime/state";

export const environmentTagPreferencesAtom = Atom.make<{
  readonly primaryEnvironmentId: string | null;
  readonly remoteTags: ReadonlyMap<string, ReadonlyArray<string>>;
}>({ primaryEnvironmentId: null, remoteTags: new Map() }).pipe(Atom.keepAlive);
