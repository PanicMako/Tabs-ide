import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Headers from "effect/unstable/http/Headers";

export const httpHeaderRedactionLayer = Layer.effect(
  Headers.CurrentRedactedNames,
  // Referrers and redirects can contain signed asset URLs and login codes.
  Effect.map(Headers.CurrentRedactedNames, (names) => [
    ...names,
    "dpop",
    "expo-session",
    "referer",
    "location",
    "sec-websocket-protocol",
  ]),
);
