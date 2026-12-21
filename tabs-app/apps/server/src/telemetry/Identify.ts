import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Crypto from "node:crypto";
import { ServerConfig } from "../config.ts";

/** Never reuse identifiers that an older server could have sent to a different project. */
export const clearLegacyTelemetryIdentifier = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const { legacyAnonymousIdPath, anonymousIdPath } = yield* ServerConfig;
  if (legacyAnonymousIdPath && legacyAnonymousIdPath !== anonymousIdPath) {
    yield* fs.remove(legacyAnonymousIdPath, { force: true });
  }
});

/** Called only when basic analytics is enabled and a Tabs project is configured. Never reads provider account/authentication files. */
export const getTelemetryIdentifier = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const { anonymousIdPath } = yield* ServerConfig;
  const existing = yield* fileSystem
    .readFileString(anonymousIdPath)
    .pipe(Effect.orElseSucceed(() => ""));
  // Rotate legacy/non-UUID identifiers rather than retaining provider-derived identity.
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(existing)) {
    return existing;
  }
  const identifier = Crypto.randomUUID();
  yield* fileSystem.writeFileString(anonymousIdPath, identifier, { mode: 0o600 });
  return identifier;
}).pipe(Effect.orElseSucceed(() => null));

/** Opt-out removes the installation identifier; a later opt-in starts a new identity. */
export const clearTelemetryIdentifier = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const { anonymousIdPath } = yield* ServerConfig;
  if (yield* fileSystem.exists(anonymousIdPath)) {
    yield* fileSystem.remove(anonymousIdPath);
  }
});
