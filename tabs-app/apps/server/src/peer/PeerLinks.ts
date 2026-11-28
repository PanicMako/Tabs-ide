import {
  AuthAccessTokenResult,
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthPeerOperateScope,
  AuthPeerPairClientScope,
  AuthPeerReadScope,
  AuthTokenExchangeGrantType,
  type EnvironmentId,
  ExecutionEnvironmentDescriptor,
  PEER_LINK_SESSION_END_PATH,
  PEER_LINK_ISSUE_CLIENT_PAIRING_PATH,
  PEER_LINK_SESSION_PATH,
  PeerLink,
  type PeerLinkAccess,
  PeerLinkClientPairingCredential,
  type PeerLinkClientPairingResult,
  type PeerLinkCreateInput,
  PeerLinkError,
  PeerLinkName,
  PeerLinkRemoveResult,
  PeerLinkSession,
  type PeerLinkSummary,
  TrimmedNonEmptyString,
} from "@tabs/contracts";
import { directPeerOrigin as peerOrigin } from "@tabs/shared/hostClassification";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";

export const PEER_LINK_SUBJECT = "peer-environment";

export { peerOrigin };

export const peerLinkScopes = (access: PeerLinkAccess, allowClientPairing = false) =>
  access === "operate"
    ? [
        AuthPeerReadScope,
        AuthPeerOperateScope,
        ...(allowClientPairing ? [AuthPeerPairClientScope] : []),
      ]
    : [AuthPeerReadScope];

const StoredLink = Schema.Struct({
  ...PeerLink.fields,
  token: Schema.RedactedFromValue(TrimmedNonEmptyString),
});
type StoredLink = typeof StoredLink.Type;

const StoredLinks = Schema.fromJsonString(
  Schema.toCodecJson(
    Schema.Struct({
      version: Schema.Literal(1),
      links: Schema.Array(StoredLink),
    }),
  ),
);
const decodeStoredLinks = Schema.decodeUnknownEffect(StoredLinks);
const encodeStoredLinks = Schema.encodeEffect(StoredLinks);
const storedSecret = "linked-environments";

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

const publicLink = (stored: StoredLink): PeerLink => ({
  environmentId: stored.environmentId,
  label: stored.label,
  urls: stored.urls,
  access: stored.access,
  ...(stored.allowClientPairing ? { allowClientPairing: true } : {}),
  linkedAt: stored.linkedAt,
  expiresAt: stored.expiresAt,
});

type PeerErrorReason = PeerLinkError["reason"];
const fail = (reason: PeerErrorReason, message: string) =>
  Effect.fail(new PeerLinkError({ reason, message }));
const failStorage = () =>
  fail("storage", "Linked environments could not be read or saved on this machine.");

export interface ResolvedPeerLink {
  readonly origin: string;
  /** Server-side only. Use this credential only at the verified origin. */
  readonly token: Redacted.Redacted<string>;
  readonly link: PeerLink;
  readonly allowClientPairing?: boolean;
}

export class PeerLinks extends Context.Service<
  PeerLinks,
  {
    readonly link: (input: PeerLinkCreateInput) => Effect.Effect<PeerLink, PeerLinkError>;
    readonly pairClient: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<PeerLinkClientPairingResult, PeerLinkError>;
    readonly list: Effect.Effect<ReadonlyArray<PeerLinkSummary>, PeerLinkError>;
    readonly names: Effect.Effect<ReadonlyArray<typeof PeerLinkName.Type>, PeerLinkError>;
    readonly unlink: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<typeof PeerLinkRemoveResult.Type, PeerLinkError>;
    readonly resolve: (
      environmentId: EnvironmentId,
    ) => Effect.Effect<ResolvedPeerLink, PeerLinkError>;
  }
>()("tabs/peer/PeerLinks") {}

const make = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const fetchPeer = yield* FetchHttpClient.Fetch;
  const lock = yield* Semaphore.make(1);
  const enabled = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.linkedEnvironmentsEnabled),
    Effect.orElseSucceed(() => false),
  );
  const requireEnabled = Effect.gen(function* () {
    if (!(yield* enabled)) {
      return yield* fail("disabled", "Linked environments is off on this machine.");
    }
  });

  const read = secrets.get(storedSecret).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed([] as ReadonlyArray<StoredLink>),
        onSome: (bytes) =>
          decodeStoredLinks(textDecoder.decode(bytes)).pipe(
            Effect.map((document) => document.links),
          ),
      }),
    ),
    Effect.catch(failStorage),
  );

  const save = (links: ReadonlyArray<StoredLink>) =>
    encodeStoredLinks({ version: 1, links }).pipe(
      Effect.flatMap((data) => secrets.set(storedSecret, textEncoder.encode(data))),
      Effect.catch(failStorage),
    );

  const request = (origin: string, path: string, init?: RequestInit) =>
    Effect.tryPromise({
      try: (signal) =>
        fetchPeer(new URL(path, origin), {
          ...init,
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
        }),
      catch: () =>
        new PeerLinkError({ reason: "unreachable", message: `${origin} did not answer securely.` }),
    });

  const decode = <A>(origin: string, response: Response, schema: Schema.Decoder<A>) =>
    Effect.tryPromise({
      try: () => response.json() as Promise<unknown>,
      catch: () => undefined,
    }).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.toCodecJson(schema))),
      Effect.catch(() =>
        fail(
          "incompatible",
          `${origin} returned an unsupported response. Update Tabs on both machines.`,
        ),
      ),
    );

  const descriptor = Effect.fn("PeerLinks.descriptor")(function* (origin: string) {
    const response = yield* request(origin, "/.well-known/t3/environment");
    if (!response.ok) {
      return yield* fail("incompatible", `${origin} does not advertise a Tabs environment.`);
    }
    const peer = yield* decode(origin, response, ExecutionEnvironmentDescriptor);
    if (!peer.capabilities.peerLinks) {
      return yield* fail(
        "incompatible",
        `${origin} does not support direct links. Update Tabs on that machine.`,
      );
    }
    return peer;
  });

  const authorize = (token: Redacted.Redacted<string>) => ({
    authorization: `Bearer ${Redacted.value(token)}`,
  });

  const session = Effect.fn("PeerLinks.session")(function* (
    origin: string,
    environmentId: EnvironmentId,
    token: Redacted.Redacted<string>,
  ) {
    const response = yield* request(origin, PEER_LINK_SESSION_PATH, { headers: authorize(token) });
    if (response.status === 401 || response.status === 403) {
      return yield* fail(
        "revoked",
        "This link is no longer accepted by the other machine. Pair again to reconnect.",
      );
    }
    if (!response.ok) {
      return yield* fail("unreachable", `${origin} could not verify the linked session.`);
    }
    const active = yield* decode(origin, response, PeerLinkSession);
    if (active.environmentId !== environmentId) {
      return yield* fail("wrong_environment", `${origin} answered as a different environment.`);
    }
    return active;
  });

  const endSession = (origin: string, token: Redacted.Redacted<string>) =>
    request(origin, PEER_LINK_SESSION_END_PATH, {
      method: "POST",
      headers: authorize(token),
    }).pipe(
      Effect.map((response) => response.ok || response.status === 401 || response.status === 403),
      Effect.orElseSucceed(() => false),
    );

  const resolveStored = Effect.fn("PeerLinks.resolveStored")(function* (
    stored: StoredLink,
    allowDisabled = false,
  ) {
    if (!allowDisabled) yield* requireEnabled;
    const now = yield* DateTime.now;
    if (stored.expiresAt.epochMilliseconds <= now.epochMilliseconds) {
      return yield* fail("expired", "This link expired. Pair again to reconnect.");
    }
    let lastError = new PeerLinkError({
      reason: "unreachable",
      message: "The linked environment is unavailable.",
    });
    for (const url of stored.urls) {
      const origin = peerOrigin(url);
      if (!origin) continue;
      const result = yield* Effect.result(
        Effect.gen(function* () {
          const peer = yield* descriptor(origin);
          if (peer.environmentId !== stored.environmentId) {
            return yield* fail(
              "wrong_environment",
              `${origin} now points to a different environment.`,
            );
          }
          const active = yield* session(origin, stored.environmentId, stored.token);
          if (
            active.access !== stored.access ||
            active.expiresAt.epochMilliseconds <= now.epochMilliseconds
          ) {
            return yield* fail(
              "revoked",
              "The peer session's access changed. Pair again to reconnect.",
            );
          }
          return {
            origin,
            token: stored.token,
            allowClientPairing:
              stored.allowClientPairing === true && active.allowClientPairing === true,
            link: { ...publicLink(stored), label: peer.label, expiresAt: active.expiresAt },
          } satisfies ResolvedPeerLink;
        }),
      );
      if (result._tag === "Success") return result.success;
      if (result.failure.reason === "revoked") return yield* result.failure;
      lastError = result.failure;
    }
    return yield* lastError;
  });

  const retire = (stored: StoredLink) =>
    resolveStored(stored, true).pipe(
      Effect.flatMap(({ origin, token }) => endSession(origin, token)),
      Effect.catch((error) =>
        Effect.succeed(error.reason === "expired" || error.reason === "revoked"),
      ),
    );

  const link = (input: PeerLinkCreateInput) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        yield* requireEnabled;
        if (input.allowClientPairing && input.access !== "operate") {
          return yield* fail("pairing_rejected", "Client pairing requires an operating link.");
        }
        const urls = [...new Set([input.url, ...(input.alternateUrls ?? [])].map(peerOrigin))];
        if (urls.includes(null) || urls.length > 5) {
          return yield* fail(
            "invalid_address",
            "Enter up to five HTTPS origins or HTTP loopback origins, with no path or credentials.",
          );
        }

        const own = yield* environment.getDescriptor;
        const records = yield* read;
        const candidates: Array<{ origin: string; peer: ExecutionEnvironmentDescriptor }> = [];
        let lastFailure: PeerLinkError | null = null;
        for (const origin of urls) {
          if (origin === null) continue;
          const result = yield* Effect.result(descriptor(origin));
          if (result._tag === "Failure") {
            lastFailure = result.failure;
          } else if (result.success.environmentId === own.environmentId) {
            lastFailure = new PeerLinkError({
              reason: "self",
              message: "Choose an environment on a different Tabs server.",
            });
          } else if (
            input.expectedEnvironmentId &&
            result.success.environmentId !== input.expectedEnvironmentId
          ) {
            lastFailure = new PeerLinkError({
              reason: "wrong_environment",
              message: `${origin} answered as a different environment.`,
            });
          } else {
            candidates.push({ origin, peer: result.success });
          }
        }
        const first = candidates[0];
        if (!first) {
          return yield* (
            lastFailure ??
              new PeerLinkError({
                reason: "unreachable",
                message: "No peer environment answered.",
              })
          );
        }
        const { origin, peer } = first;
        if (candidates.some((candidate) => candidate.peer.environmentId !== peer.environmentId)) {
          return yield* fail("wrong_environment", "The addresses point to different environments.");
        }

        const response = yield* request(origin, "/oauth/token", {
          method: "POST",
          body: new URLSearchParams({
            grant_type: AuthTokenExchangeGrantType,
            subject_token: Redacted.value(input.pairingCode),
            subject_token_type: AuthEnvironmentBootstrapTokenType,
            requested_token_type: AuthAccessTokenType,
            scope: peerLinkScopes(input.access, input.allowClientPairing).join(" "),
            client_label: own.label,
            client_device_type: "bot",
          }),
        });
        if (!response.ok) {
          return yield* fail(
            "pairing_rejected",
            "The peer refused the code. Check that it is unused, unexpired, and grants the selected access.",
          );
        }
        const issued = yield* decode(origin, response, AuthAccessTokenResult);
        if (issued.token_type !== "Bearer") {
          return yield* fail(
            "incompatible",
            "The peer did not issue a direct-link bearer credential.",
          );
        }
        const token = Redacted.make(issued.access_token);
        const active = yield* session(origin, peer.environmentId, token);
        if (
          active.access !== input.access ||
          (active.allowClientPairing === true) !== (input.allowClientPairing === true)
        ) {
          yield* endSession(origin, token);
          return yield* fail(
            "pairing_rejected",
            "The peer granted different access. Create a new code with the selected access.",
          );
        }
        const linkedAt = yield* DateTime.now;
        const stored = {
          environmentId: peer.environmentId,
          label: peer.label,
          urls: [origin, ...candidates.slice(1).map((candidate) => candidate.origin)],
          access: active.access,
          ...(active.allowClientPairing ? { allowClientPairing: true } : {}),
          linkedAt: DateTime.toUtc(linkedAt),
          expiresAt: active.expiresAt,
          token,
        } satisfies StoredLink;
        const previous = records.find((record) => record.environmentId === stored.environmentId);
        yield* save([
          ...records.filter((record) => record.environmentId !== stored.environmentId),
          stored,
        ]).pipe(Effect.onError(() => endSession(origin, token)));
        if (previous) yield* retire(previous);
        return publicLink(stored);
      }),
    );

  const list = Effect.gen(function* () {
    const links = yield* read;
    const isEnabled = yield* enabled;
    const renamed = new Map<
      EnvironmentId,
      { readonly original: StoredLink; readonly label: string }
    >();
    const summaries = yield* Effect.forEach(
      links.toSorted((left, right) => left.label.localeCompare(right.label)),
      (stored) =>
        isEnabled
          ? resolveStored(stored).pipe(
              Effect.map(({ link }): PeerLinkSummary => {
                if (link.label !== stored.label) {
                  renamed.set(stored.environmentId, { original: stored, label: link.label });
                }
                return { ...link, status: "reachable" };
              }),
              Effect.catch((error) =>
                Effect.succeed({
                  ...publicLink(stored),
                  status:
                    error.reason === "expired" || error.reason === "revoked"
                      ? error.reason
                      : "unreachable",
                } satisfies PeerLinkSummary),
              ),
            )
          : Effect.succeed({
              ...publicLink(stored),
              status: "unreachable",
            } satisfies PeerLinkSummary),
      { concurrency: 5 },
    );
    if (renamed.size > 0) {
      yield* lock.withPermits(1)(
        Effect.gen(function* () {
          // Probes run outside the lock. Keep newer labels and credentials, and never resurrect an unlink.
          const updated = [...(yield* read)];
          let changed = false;
          for (const [index, stored] of updated.entries()) {
            const rename = renamed.get(stored.environmentId);
            if (
              rename === undefined ||
              stored.label !== rename.original.label ||
              stored.linkedAt.epochMilliseconds !== rename.original.linkedAt.epochMilliseconds ||
              Redacted.value(stored.token) !== Redacted.value(rename.original.token)
            ) {
              continue;
            }
            updated[index] = { ...stored, label: rename.label };
            changed = true;
          }
          if (changed) yield* save(updated);
        }).pipe(
          Effect.catch(() =>
            Effect.logWarning("Could not save updated linked environment labels."),
          ),
        ),
      );
    }
    return summaries;
  });
  const names = Effect.gen(function* () {
    const now = yield* DateTime.now;
    const links = yield* read;
    return links
      .filter((stored) => stored.expiresAt.epochMilliseconds > now.epochMilliseconds)
      .map(({ environmentId, label }) => ({ environmentId, label }));
  });

  const unlink = (environmentId: EnvironmentId) =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const links = yield* read;
        const stored = links.find((entry) => entry.environmentId === environmentId);
        if (!stored) return { removed: false, endedThere: false };
        yield* save(links.filter((entry) => entry.environmentId !== environmentId));
        return { removed: true, endedThere: yield* retire(stored) };
      }),
    );

  const resolve = (environmentId: EnvironmentId) =>
    requireEnabled.pipe(
      Effect.andThen(read),
      Effect.flatMap((links) => {
        const stored = links.find((entry) => entry.environmentId === environmentId);
        return stored
          ? resolveStored(stored)
          : fail("unknown_link", "This linked environment is not saved.");
      }),
    );

  const pairClient = Effect.fn("PeerLinks.pairClient")(function* (environmentId: EnvironmentId) {
    const peer = yield* resolve(environmentId);
    const urls = [peer.origin, ...peer.link.urls.filter((url) => url !== peer.origin)] as const;
    if (!peer.allowClientPairing) return { type: "manual", environmentId, urls } as const;
    const response = yield* request(peer.origin, PEER_LINK_ISSUE_CLIENT_PAIRING_PATH, {
      method: "POST",
      headers: { ...authorize(peer.token), "content-type": "application/json" },
      body: JSON.stringify({ environmentId }),
    });
    if ([401, 403, 404, 405].includes(response.status)) {
      return { type: "manual", environmentId, urls } as const;
    }
    if (!response.ok) {
      return yield* fail(
        "pairing_rejected",
        "The linked environment could not create a pairing code.",
      );
    }
    const issued = yield* decode(peer.origin, response, PeerLinkClientPairingCredential);
    if (issued.environmentId !== environmentId) {
      return yield* fail("wrong_environment", "The pairing came from a different environment.");
    }
    return { type: "credential", ...issued, urls } as const;
  });

  return PeerLinks.of({ link, list, names, unlink, resolve, pairClient });
});

export const layer = Layer.effect(PeerLinks, make);
