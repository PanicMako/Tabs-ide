import { resolveCatalogDependencies } from "./resolve-catalog.ts";

export function resolveServerRuntimeDependencies(
  dependencies: Readonly<Record<string, string>>,
  catalog: Record<string, unknown>,
): Record<string, string> {
  // The server bundle already contains workspace packages and these patched packages.
  const external = Object.fromEntries(
    Object.entries(dependencies).filter(
      ([name, spec]) =>
        name !== "@pierre/diffs" && name !== "@muse-code/sdk" && !spec.startsWith("workspace:"),
    ),
  );
  return resolveCatalogDependencies(external, catalog, "apps/server") as Record<string, string>;
}
