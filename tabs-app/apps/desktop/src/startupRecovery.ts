import type { DesktopUpdateState } from "@tabs/contracts";
import { compareSemverVersions } from "@tabs/shared/semver";

export const STARTUP_RECOVERY_ORIGIN = "https://startup-recovery.invalid";
export const TABS_RELEASES_URL = "https://github.com/PanicMako/Tabs-ide/releases";
const RELEASE_VERSION = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/;
const actions = ["update", "reinstall", "releases", "copy", "quit"] as const;
type RecoveryAction = (typeof actions)[number];

export function parseStartupRecoveryAction(url: string): RecoveryAction | undefined {
  return actions.find((action) => url === `${STARTUP_RECOVERY_ORIGIN}/${action}`);
}

export function lastWorkingReleaseUrl(
  lastStartedVersion: string | null,
  currentVersion: string,
): string | null {
  return lastStartedVersion &&
    lastStartedVersion !== currentVersion &&
    RELEASE_VERSION.test(lastStartedVersion)
    ? `${TABS_RELEASES_URL}/tag/v${lastStartedVersion}`
    : null;
}

export function startupRecoveryUpdateVersion(update: DesktopUpdateState): string | null {
  if (!update.enabled) return null;
  const version =
    update.status === "downloaded"
      ? update.downloadedVersion
      : update.status === "available"
        ? update.availableVersion
        : null;
  return version &&
    RELEASE_VERSION.test(version) &&
    compareSemverVersions(version, update.currentVersion) > 0
    ? version
    : null;
}

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

const link = (action: RecoveryAction, label: string) =>
  `<a href="${STARTUP_RECOVERY_ORIGIN}/${action}">${escape(label)}</a>`;

export function startupRecoveryPage(input: {
  details: string;
  update: DesktopUpdateState;
  lastStartedVersion: string | null;
  applyingUpdate: boolean;
}): string {
  const { details, update, lastStartedVersion, applyingUpdate } = input;
  const version = startupRecoveryUpdateVersion(update);
  const reinstall = lastWorkingReleaseUrl(lastStartedVersion, update.currentVersion);
  const status = applyingUpdate
    ? "Preparing update…"
    : update.status === "checking"
      ? "Checking for a newer version…"
      : update.message;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Tabs startup recovery</title><style>
  :root { color-scheme: light dark; font: 14px system-ui, sans-serif }
  body { margin: 0; padding: 24px; background: Canvas; color: CanvasText }
  h1 { font-size: 22px; margin: 0 0 8px }
  p { margin: 0 0 16px }
  nav { display: flex; flex-wrap: wrap; gap: 8px; margin-block: 16px }
  a { color: inherit; border: 1px solid GrayText; border-radius: 16px; padding: 6px 12px; text-decoration: none }
  a:hover { background: ButtonFace }
  a:focus-visible { outline: 2px solid Highlight; outline-offset: 2px }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 40vh; overflow: auto; border: 1px solid GrayText; border-radius: 12px; padding: 12px }
</style></head><body><main>
<h1>Tabs could not start</h1><p>Version ${escape(update.currentVersion)}</p>
${status ? `<p role="status">${escape(status)}</p>` : ""}
<nav aria-label="Recovery actions">
${version && !applyingUpdate ? link("update", `Update to ${version}`) : ""}
${reinstall ? link("reinstall", `Download ${lastStartedVersion}`) : ""}
${link("releases", "Open releases")}
${link("copy", "Copy diagnostics")}
${link("quit", "Quit")}
</nav>
<pre tabindex="0" aria-label="Startup diagnostics">${escape(details)}</pre>
</main></body></html>`;
}
