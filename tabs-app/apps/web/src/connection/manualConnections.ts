import {
  bootstrapRemoteBearerSession,
  resolveRemoteWebSocketConnectionUrl,
} from "@tabs/client-runtime/authorization";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
  type PreparedConnection,
  RelayConnectionRegistration,
  RelayConnectionTarget,
  SshConnectionProfile,
  SshConnectionRegistration,
  SshConnectionTarget,
} from "@tabs/client-runtime/connection";
import { fetchRemoteEnvironmentDescriptor } from "@tabs/client-runtime/environment";
import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  registerConnectionInCatalog,
  removeConnectionFromCatalog,
} from "@tabs/client-runtime/platform";
import {
  AuthSettingsWriteScope,
  AuthStandardClientScopes,
  type DesktopSshEnvironmentTarget,
  type EnvironmentId,
  type ExecutionEnvironmentDescriptor,
} from "@tabs/contracts";
import { directPeerOrigin } from "@tabs/shared/hostClassification";
import { oauthScopeSetEquals } from "@tabs/shared/oauthScope";
import { type ResolvedRemotePairingTarget, resolveRemotePairingTarget } from "@tabs/shared/remote";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { FetchHttpClient } from "effect/unstable/http";

const CatalogJson = Schema.fromJsonString(ConnectionCatalogDocument);
const decodeCatalog = Schema.decodeUnknownSync(CatalogJson);
const encodeCatalog = Schema.encodeSync(CatalogJson);
const WEB_CONNECTION_CATALOG_KEY = "tabs:connection-catalog";

export interface SavedManualConnection {
  readonly environmentId: string;
  readonly label: string;
  readonly kind: "remote" | "ssh" | "relay";
}

async function readCatalog() {
  const raw = window.desktopBridge?.getConnectionCatalog
    ? await window.desktopBridge.getConnectionCatalog()
    : localStorage.getItem(WEB_CONNECTION_CATALOG_KEY);
  if (!raw) return EMPTY_CONNECTION_CATALOG_DOCUMENT;
  try {
    return decodeCatalog(raw);
  } catch {
    return EMPTY_CONNECTION_CATALOG_DOCUMENT;
  }
}

async function writeCatalog(catalog: typeof ConnectionCatalogDocument.Type) {
  const encoded = encodeCatalog(catalog);
  if (window.desktopBridge?.setConnectionCatalog) {
    const stored = await window.desktopBridge.setConnectionCatalog(encoded);
    if (stored !== true) throw new Error("Desktop connection storage is unavailable.");
    return;
  }
  localStorage.setItem(WEB_CONNECTION_CATALOG_KEY, encoded);
}

export async function removeRelayConnections(): Promise<void> {
  const catalog = await readCatalog();
  const next = catalog.targets
    .filter((target) => target._tag === "RelayConnectionTarget")
    .reduce((current, target) => removeConnectionFromCatalog(current, target), catalog);
  if (next !== catalog) await writeCatalog(next);
}

export async function listManualConnections(): Promise<readonly SavedManualConnection[]> {
  const catalog = await readCatalog();
  return catalog.targets.map((target) => ({
    environmentId: target.environmentId,
    label: target.label,
    kind:
      target._tag === "SshConnectionTarget"
        ? "ssh"
        : target._tag === "RelayConnectionTarget"
          ? "relay"
          : "remote",
  }));
}

export const DIRECT_SETTINGS_PAIRING_SCOPES = [
  ...AuthStandardClientScopes,
  AuthSettingsWriteScope,
] as const;

export async function registerManualRemote(input: {
  readonly host: string;
  readonly pairingCode: string;
  readonly requestSettingsAccess?: boolean;
}) {
  if (input.requestSettingsAccess && !window.desktopBridge) {
    throw new Error("Pairing with settings access is only available in the desktop app.");
  }
  const target = resolveRemotePairingTarget(input);
  const descriptor = await Effect.runPromise(
    fetchRemoteEnvironmentDescriptor({ httpBaseUrl: target.httpBaseUrl }).pipe(
      Effect.provide(FetchHttpClient.layer),
    ),
  );
  return registerRemoteBearerConnection(
    target,
    descriptor,
    input.requestSettingsAccess ? "settings" : "standard",
  );
}

const restrictedPairingHttpOptions: RequestInit = {
  redirect: "error",
  cache: "no-store",
  credentials: "omit",
};

export async function registerLinkedPeerRemote(input: {
  readonly urls: readonly string[];
  readonly pairingCode: string;
  readonly expectedEnvironmentId: EnvironmentId;
}) {
  const origins = [...new Set(input.urls.map(directPeerOrigin))]
    .filter((origin) => origin !== null)
    .slice(0, 5);
  if (origins.length === 0) {
    throw new Error(
      "Enter an HTTPS address or an HTTP loopback address for the owning environment.",
    );
  }
  const candidates = origins.map(async (host) => {
    const target = resolveRemotePairingTarget({ host, pairingCode: input.pairingCode });
    const descriptor = await Effect.runPromise(
      fetchRemoteEnvironmentDescriptor({ httpBaseUrl: target.httpBaseUrl, timeoutMs: 5_000 }).pipe(
        Effect.provide(FetchHttpClient.layer),
        Effect.provideService(FetchHttpClient.RequestInit, restrictedPairingHttpOptions),
      ),
    );
    return descriptor.environmentId === input.expectedEnvironmentId ? { target, descriptor } : null;
  });
  for (const pending of candidates.map((candidate) => candidate.catch(() => null))) {
    const candidate = await pending;
    if (candidate) {
      return registerRemoteBearerConnection(candidate.target, candidate.descriptor, "peer");
    }
  }
  throw new Error("This device could not reach the owning environment at the available addresses.");
}

async function registerRemoteBearerConnection(
  target: ResolvedRemotePairingTarget,
  descriptor: ExecutionEnvironmentDescriptor,
  mode: "standard" | "settings" | "peer",
) {
  const linkedPeer = mode === "peer";
  const scopes = mode === "settings" ? DIRECT_SETTINGS_PAIRING_SCOPES : AuthStandardClientScopes;
  const access = await Effect.runPromise(
    bootstrapRemoteBearerSession({
      httpBaseUrl: target.httpBaseUrl,
      credential: target.credential,
      scopes,
    }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(
        FetchHttpClient.RequestInit,
        mode === "standard" ? {} : restrictedPairingHttpOptions,
      ),
    ),
  ).catch(() => {
    if (linkedPeer) {
      throw new Error(
        "The owning environment did not accept the pairing code. Get a new code and try again.",
      );
    }
    if (mode === "settings") {
      throw new Error(
        "The server did not accept the code with settings access. On the owning desktop, open Settings → Connections → Let another device in and make a new code with settings access. If that option is unavailable, update the host or manage issue trackers there.",
      );
    }
    throw new Error("The server did not accept the pairing code. Get a new code and try again.");
  });
  if (
    mode === "settings" &&
    (access.token_type !== "Bearer" || !oauthScopeSetEquals(access.scope, scopes))
  ) {
    throw new Error(
      "The server returned a session with different permissions. Update the owning server and make a new code with settings access, or manage issue trackers on the host.",
    );
  }
  if (linkedPeer && access.token_type !== "Bearer") {
    throw new Error("The owning environment did not issue a desktop bearer session.");
  }
  const connectionId = `bearer:${descriptor.environmentId}`;
  const registration = new BearerConnectionRegistration({
    target: new BearerConnectionTarget({
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      connectionId,
    }),
    profile: new BearerConnectionProfile({
      connectionId,
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      httpBaseUrl: target.httpBaseUrl,
      wsBaseUrl: target.wsBaseUrl,
    }),
    credential: new BearerConnectionCredential({ token: access.access_token }),
  });
  const catalog = await readCatalog();
  if (
    !linkedPeer ||
    !catalog.targets.some((entry) => entry.environmentId === descriptor.environmentId)
  ) {
    await writeCatalog(registerConnectionInCatalog(catalog, registration));
  }
  return descriptor.environmentId;
}

export async function registerManualSsh(target: DesktopSshEnvironmentTarget) {
  const bridge = window.desktopBridge;
  if (!bridge) throw new Error("SSH environments are only available in the desktop app.");
  const bootstrap = await bridge.ensureSshEnvironment(target, { issuePairingToken: true });
  if (!bootstrap.pairingToken)
    throw new Error("The SSH environment did not issue a pairing token.");
  const descriptor = await bridge.fetchSshEnvironmentDescriptor(bootstrap.httpBaseUrl);
  await bridge.bootstrapSshBearerSession(bootstrap.httpBaseUrl, bootstrap.pairingToken);
  const connectionId = `ssh:${descriptor.environmentId}`;
  const registration = new SshConnectionRegistration({
    target: new SshConnectionTarget({
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      connectionId,
    }),
    profile: new SshConnectionProfile({
      connectionId,
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      target: bootstrap.target,
    }),
  });
  await writeCatalog(registerConnectionInCatalog(await readCatalog(), registration));
  return descriptor.environmentId;
}

export async function registerRelayConnection(input: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}): Promise<void> {
  await writeCatalog(
    registerConnectionInCatalog(
      await readCatalog(),
      new RelayConnectionRegistration({
        target: new RelayConnectionTarget(input),
      }),
    ),
  );
}

export async function removeManualConnection(environmentId: string) {
  invalidateManualConnectionHttpAccess(environmentId);
  const catalog = await readCatalog();
  const target = catalog.targets.find((entry) => entry.environmentId === environmentId);
  if (!target) return;
  if (target._tag === "SshConnectionTarget") {
    const profile = catalog.profiles.find(
      (entry) =>
        entry._tag === "SshConnectionProfile" && entry.connectionId === target.connectionId,
    );
    if (profile?._tag === "SshConnectionProfile") {
      await window.desktopBridge?.disconnectSshEnvironment(profile.target).catch(() => undefined);
    }
  }
  await writeCatalog(removeConnectionFromCatalog(catalog, target));
}

type DirectConnectionPreparation = {
  readonly httpBaseUrl: string;
  readonly wsBaseUrl: string;
  readonly bearerToken: string;
  readonly connectionMethod: "direct" | "ssh";
};

type ManualCatalog = Awaited<ReturnType<typeof readCatalog>>;
type ManualTarget = ManualCatalog["targets"][number];
const sshHttpAccess = new Map<
  string,
  {
    readonly expiresAt: number;
    readonly pending: Promise<DirectConnectionPreparation>;
  }
>();

export function invalidateManualConnectionHttpAccess(environmentId: string) {
  sshHttpAccess.delete(environmentId);
}

function prepareManualSshHttpAccess(profile: typeof SshConnectionProfile.Type) {
  const cached = sshHttpAccess.get(profile.environmentId);
  if (cached && cached.expiresAt > Date.now()) return cached.pending;

  const pending = (async (): Promise<DirectConnectionPreparation> => {
    const bridge = window.desktopBridge;
    if (!bridge) throw new Error("SSH environments are only available in the desktop app.");
    const bootstrap = await bridge.ensureSshEnvironment(profile.target, {
      issuePairingToken: true,
    });
    if (!bootstrap.pairingToken) {
      throw new Error("The SSH environment did not issue a pairing token.");
    }
    const access = await bridge.bootstrapSshBearerSession(
      bootstrap.httpBaseUrl,
      bootstrap.pairingToken,
    );
    return {
      httpBaseUrl: bootstrap.httpBaseUrl,
      wsBaseUrl: bootstrap.wsBaseUrl,
      bearerToken: access.access_token,
      connectionMethod: "ssh",
    };
  })();
  sshHttpAccess.set(profile.environmentId, { pending, expiresAt: Date.now() + 120_000 });
  void pending.catch(() => {
    if (sshHttpAccess.get(profile.environmentId)?.pending === pending) {
      invalidateManualConnectionHttpAccess(profile.environmentId);
    }
  });
  return pending;
}

async function prepareManualHttpAccess(
  catalog: ManualCatalog,
  target: Exclude<ManualTarget, { readonly _tag: "RelayConnectionTarget" }>,
): Promise<DirectConnectionPreparation> {
  const profile = catalog.profiles.find((entry) => entry.connectionId === target.connectionId);
  if (target._tag === "SshConnectionTarget") {
    if (profile?._tag !== "SshConnectionProfile") {
      throw new Error("This SSH environment's saved connection details are incomplete.");
    }
    return prepareManualSshHttpAccess(profile);
  }

  const credential = catalog.credentials.find(
    (entry) => entry.connectionId === target.connectionId,
  );
  if (
    profile?._tag !== "BearerConnectionProfile" ||
    credential?.credential._tag !== "BearerConnectionCredential"
  ) {
    throw new Error("This environment's saved connection details are incomplete.");
  }
  return {
    httpBaseUrl: profile.httpBaseUrl,
    wsBaseUrl: profile.wsBaseUrl,
    bearerToken: credential.credential.token,
    connectionMethod: "direct",
  };
}

export async function resolveManualConnectionHttpAccess(
  environmentId: string,
): Promise<DirectConnectionPreparation> {
  const catalog = await readCatalog();
  const target = catalog.targets.find((entry) => entry.environmentId === environmentId);
  if (!target) throw new Error("The saved environment no longer exists.");
  if (target._tag === "RelayConnectionTarget") {
    throw new Error("Open a direct or SSH connection to this environment first.");
  }
  return prepareManualHttpAccess(catalog, target);
}

/** Prepares authenticated HTTP access without opening a socket or issuing a ticket. */
export async function resolveManualPreparedHttpConnection(
  environmentId: EnvironmentId,
): Promise<PreparedConnection | null> {
  const catalog = await readCatalog();
  const target = catalog.targets.find((entry) => entry.environmentId === environmentId);
  if (!target) throw new Error("The saved environment no longer exists.");
  if (target instanceof RelayConnectionTarget) return null;

  const access = await prepareManualHttpAccess(catalog, target);
  return {
    environmentId,
    label: target.label,
    httpBaseUrl: access.httpBaseUrl,
    socketUrl: access.wsBaseUrl,
    httpAuthorization: { _tag: "Bearer", token: access.bearerToken },
    target,
  };
}

export async function resolveManualConnectionSocketUrl(environmentId: string): Promise<string> {
  const catalog = await readCatalog();
  const target = catalog.targets.find((entry) => entry.environmentId === environmentId);
  if (!target) throw new Error("The saved environment no longer exists.");
  if (target._tag === "RelayConnectionTarget") {
    const { resolveRelayConnectionSocketUrl } = await import("~/cloud/runtime");
    return resolveRelayConnectionSocketUrl(target.environmentId);
  }
  const access = await prepareManualHttpAccess(catalog, target);
  try {
    return await Effect.runPromise(
      resolveRemoteWebSocketConnectionUrl(access).pipe(Effect.provide(FetchHttpClient.layer)),
    );
  } catch (error) {
    invalidateManualConnectionHttpAccess(environmentId);
    throw error;
  }
}

export async function connectManualConnection(environmentId: string): Promise<never> {
  const socketUrl = await resolveManualConnectionSocketUrl(environmentId);
  const destination = new URL(window.location.href);
  destination.searchParams.set("tabsWsUrl", socketUrl);
  destination.searchParams.set("tabsEnvironmentId", environmentId);
  window.location.assign(destination);
  return await new Promise<never>(() => undefined);
}
