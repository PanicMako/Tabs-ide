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
  AuthPeerManageScope,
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
import {
  classifySshEnvironmentDescriptor,
  type SshEnvironmentKind,
  verifySshEnvironment,
} from "./sshEnvironmentCompatibility";

const CatalogJson = Schema.fromJsonString(ConnectionCatalogDocument);
const decodeCatalog = Schema.decodeUnknownSync(CatalogJson);
const encodeCatalog = Schema.encodeSync(CatalogJson);
const WEB_CONNECTION_CATALOG_KEY = "tabs:connection-catalog";

export interface SavedManualConnection {
  readonly environmentId: string;
  readonly label: string;
  readonly kind: "remote" | "ssh" | "relay" | "t3";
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
  const t3Count = catalog.targets.filter(
    (target) => target._tag === "SshConnectionTarget" && target.environmentKind === "t3",
  ).length;
  return catalog.targets.map((target) => {
    const { environmentId, label } = target;
    if (target._tag === "SshConnectionTarget" && target.environmentKind === "t3") {
      const profile = catalog.profiles.find((entry) => entry.connectionId === target.connectionId);
      const hostname = profile?._tag === "SshConnectionProfile" ? profile.target.hostname : label;
      return { environmentId, label: t3EnvironmentLabel(t3Count, hostname), kind: "t3" };
    }
    return {
      environmentId,
      label,
      kind:
        target._tag === "SshConnectionTarget"
          ? "ssh"
          : target._tag === "RelayConnectionTarget"
            ? "relay"
            : "remote",
    };
  });
}

export function t3EnvironmentLabel(count: number, hostname: string): string {
  return count > 1 ? `T3 · ${hostname}` : "T3";
}

export const DIRECT_SETTINGS_PAIRING_SCOPES = [
  ...AuthStandardClientScopes,
  AuthSettingsWriteScope,
] as const;

export const DIRECT_PEER_MANAGEMENT_PAIRING_SCOPES = [
  ...AuthStandardClientScopes,
  AuthPeerManageScope,
] as const;

export async function registerManualRemote(input: {
  readonly host: string;
  readonly pairingCode: string;
  readonly requestSettingsAccess?: boolean;
  readonly requestPeerManagement?: boolean;
}) {
  if (input.requestSettingsAccess && input.requestPeerManagement) {
    throw new Error("Select the permission that matches the pairing code made on the host.");
  }
  if (input.requestPeerManagement && !window.desktopBridge) {
    throw new Error("Pairing with linked-environment access is only available in the desktop app.");
  }
  if (input.requestSettingsAccess && !window.desktopBridge) {
    throw new Error("Pairing with settings access is only available in the desktop app.");
  }
  const target = resolveRemotePairingTarget(input);
  if (input.requestPeerManagement && directPeerOrigin(target.httpBaseUrl) === null) {
    throw new Error(
      "Use an HTTPS address or an HTTP loopback address for linked-environment access.",
    );
  }
  const descriptor = await Effect.runPromise(
    fetchRemoteEnvironmentDescriptor({ httpBaseUrl: target.httpBaseUrl }).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(
        FetchHttpClient.RequestInit,
        input.requestPeerManagement ? restrictedPairingHttpOptions : {},
      ),
    ),
  );
  return registerRemoteBearerConnection(
    target,
    descriptor,
    input.requestPeerManagement
      ? "peer-management"
      : input.requestSettingsAccess
        ? "settings"
        : "standard",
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
  mode: "standard" | "settings" | "peer" | "peer-management",
) {
  const linkedPeer = mode === "peer";
  const scopes =
    mode === "peer-management"
      ? DIRECT_PEER_MANAGEMENT_PAIRING_SCOPES
      : mode === "settings"
        ? DIRECT_SETTINGS_PAIRING_SCOPES
        : AuthStandardClientScopes;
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
    if (mode === "peer-management") {
      throw new Error(
        "The server did not accept the code with linked-environment access. Make a new code in Connections → Let another device in on the owning desktop.",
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
  if (
    mode === "peer-management" &&
    (access.token_type !== "Bearer" || !oauthScopeSetEquals(access.scope, scopes))
  ) {
    throw new Error(
      "The server returned a session with different permissions. Update the owning server and make a new code with linked-environment access.",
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
  const { descriptor, access, resolvedTarget } = await prepareSshConnection(target);
  const connectionId = `ssh:${descriptor.environmentId}`;
  const registration = new SshConnectionRegistration({
    target: new SshConnectionTarget({
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      connectionId,
      environmentKind: access.environmentKind,
    }),
    profile: new SshConnectionProfile({
      connectionId,
      environmentId: descriptor.environmentId,
      label: descriptor.label,
      target: resolvedTarget,
    }),
  });
  await writeCatalog(registerConnectionInCatalog(await readCatalog(), registration));
  sshHttpAccess.set(descriptor.environmentId, {
    pending: Promise.resolve(access),
    expiresAt: Date.now() + 120_000,
  });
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
  readonly environmentKind: SshEnvironmentKind;
  readonly sshHostname?: string;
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

function throwSshBridgeError(cause: unknown): never {
  if (cause instanceof Error) {
    const message = cause.message.replace(
      /^Error invoking remote method '[^']+': (?:\w*Error: )?/,
      "",
    );
    if (message !== cause.message) throw new Error(message, { cause });
  }
  throw cause;
}

async function prepareSshConnection(
  target: DesktopSshEnvironmentTarget,
  expectedEnvironmentId?: string,
  expectedKind?: SshEnvironmentKind,
) {
  const bridge = window.desktopBridge;
  if (!bridge) throw new Error("SSH environments are only available in the desktop app.");

  const bootstrap = await bridge
    .ensureSshEnvironment(target, { issuePairingToken: false })
    .catch(throwSshBridgeError);
  const { descriptor, environmentKind } = classifySshEnvironmentDescriptor(
    await bridge.fetchSshEnvironmentDescriptor(bootstrap.httpBaseUrl).catch(throwSshBridgeError),
  );
  verifySshEnvironment(descriptor, environmentKind, expectedEnvironmentId, expectedKind);

  const pairing = bootstrap.pairingToken
    ? bootstrap
    : await bridge
        .ensureSshEnvironment(bootstrap.target, { issuePairingToken: true })
        .catch(throwSshBridgeError);
  if (pairing.httpBaseUrl !== bootstrap.httpBaseUrl || pairing.wsBaseUrl !== bootstrap.wsBaseUrl) {
    throw new Error("The SSH tunnel changed while connecting. Try connecting again.");
  }
  if (!pairing.pairingToken) {
    throw new Error("The SSH environment did not issue a pairing token.");
  }
  const session = await bridge
    .bootstrapSshBearerSession(pairing.httpBaseUrl, pairing.pairingToken)
    .catch((cause: unknown) => {
      if (environmentKind !== "t3") throw cause;
      throw new Error("Could not sign in to T3 Code through SSH. Try connecting again.");
    });
  const access: DirectConnectionPreparation = {
    httpBaseUrl: pairing.httpBaseUrl,
    wsBaseUrl: pairing.wsBaseUrl,
    bearerToken: session.access_token,
    connectionMethod: "ssh",
    environmentKind,
    sshHostname: pairing.target.hostname,
  };
  return { descriptor, access, resolvedTarget: pairing.target };
}

function prepareManualSshHttpAccess(
  profile: typeof SshConnectionProfile.Type,
  expectedKind?: SshEnvironmentKind,
) {
  const cached = sshHttpAccess.get(profile.environmentId);
  if (cached && cached.expiresAt > Date.now()) return cached.pending;

  const pending = prepareSshConnection(profile.target, profile.environmentId, expectedKind).then(
    ({ access }) => access,
  );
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
    return prepareManualSshHttpAccess(profile, target.environmentKind);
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
    environmentKind: "tabs",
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

export async function resolveManualConnectionSocket(
  environmentId: string,
  reconnectKind?: SshEnvironmentKind,
): Promise<{
  readonly socketUrl: string;
  readonly environmentKind: SshEnvironmentKind;
  readonly sshHostname?: string;
}> {
  const catalog = await readCatalog();
  const target = catalog.targets.find((entry) => entry.environmentId === environmentId);
  if (!target) throw new Error("The saved environment no longer exists.");
  if (target._tag === "RelayConnectionTarget") {
    const { resolveRelayConnectionSocketUrl } = await import("~/cloud/runtime");
    return {
      socketUrl: await resolveRelayConnectionSocketUrl(target.environmentId),
      environmentKind: "tabs",
    };
  }
  const access = await prepareManualHttpAccess(catalog, target);
  try {
    if (access.connectionMethod === "ssh") {
      const bridge = window.desktopBridge;
      if (!bridge) throw new Error("SSH environments are only available in the desktop app.");
      const { descriptor, environmentKind } = classifySshEnvironmentDescriptor(
        await bridge.fetchSshEnvironmentDescriptor(access.httpBaseUrl).catch(throwSshBridgeError),
      );
      verifySshEnvironment(
        descriptor,
        environmentKind,
        environmentId,
        reconnectKind ?? access.environmentKind,
      );
    }
    const socketUrl = await Effect.runPromise(
      resolveRemoteWebSocketConnectionUrl(access).pipe(Effect.provide(FetchHttpClient.layer)),
    ).catch((cause: unknown) => {
      if (access.environmentKind !== "t3") throw cause;
      throw new Error("Could not authorize the T3 Code WebSocket. Try connecting again.");
    });
    return {
      socketUrl,
      environmentKind: access.environmentKind,
      ...(access.sshHostname === undefined ? {} : { sshHostname: access.sshHostname }),
    };
  } catch (error) {
    invalidateManualConnectionHttpAccess(environmentId);
    throw error;
  }
}

export async function resolveManualConnectionSocketUrl(environmentId: string): Promise<string> {
  const connection = await resolveManualConnectionSocket(environmentId);
  if (connection.environmentKind === "t3") {
    throw new Error("Connect to T3 Code from Settings → Connections.");
  }
  return connection.socketUrl;
}

export async function connectManualConnection(environmentId: string): Promise<never> {
  const socketUrl = await resolveManualConnectionSocketUrl(environmentId);
  const destination = new URL(window.location.href);
  destination.searchParams.set("tabsWsUrl", socketUrl);
  destination.searchParams.set("tabsEnvironmentId", environmentId);
  window.location.assign(destination);
  return await new Promise<never>(() => undefined);
}
