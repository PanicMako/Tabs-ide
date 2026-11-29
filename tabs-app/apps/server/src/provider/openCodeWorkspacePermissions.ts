/**
 * OpenCode treats external directory paths as wildcard patterns. A folder
 * whose literal name contains a wildcard still needs the provider's approval.
 */
export function openCodeWorkspacePatterns(roots: readonly string[] = []): readonly string[] {
  return roots.filter((root) => !/[*?]/.test(root)).map((root) => `${root.replace(/\/$/, "")}/*`);
}
