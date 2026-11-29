import { ServerSelfUpdateError } from "@tabs/contracts";
import {
  cliReleaseIndexPageUrl,
  newestCliReleaseVersion,
  type CliArchivePlatformKey,
  type CliReleaseChannel,
} from "@tabs/shared/cliRelease";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/unstable/http";

import { collectUint8StreamText } from "../stream/collectUint8StreamText.ts";

const ReleaseIndexPage = Schema.Array(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.optional(Schema.Boolean),
    assets: Schema.optional(Schema.Array(Schema.Struct({ name: Schema.String }))),
  }),
);
const decodeReleaseIndexPage = Schema.decodeUnknownEffect(Schema.fromJsonString(ReleaseIndexPage));
const MAX_RELEASE_PAGES = 10;

export const loadStandaloneReleaseTracks = Effect.fn("loadStandaloneReleaseTracks")(function* (
  platform: CliArchivePlatformKey,
  channels: ReadonlyArray<CliReleaseChannel>,
) {
  const http = yield* HttpClient.HttpClient;
  const tracks = new Map<CliReleaseChannel, string>();

  yield* Effect.gen(function* () {
    for (let page = 1; page <= MAX_RELEASE_PAGES; page += 1) {
      const releases = yield* http
        .execute(
          HttpClientRequest.get(cliReleaseIndexPageUrl(page)).pipe(
            HttpClientRequest.setHeader("Accept", "application/vnd.github+json"),
          ),
        )
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap((response) =>
            collectUint8StreamText({ stream: response.stream, maxBytes: 8 * 1024 * 1024 }),
          ),
          Effect.flatMap(({ text, truncated, invalidUtf8 }) =>
            truncated || invalidUtf8
              ? Effect.fail(new Error("Invalid Tabs release index response."))
              : Effect.succeed(text),
          ),
          Effect.flatMap(decodeReleaseIndexPage),
          Effect.mapError(
            () => new ServerSelfUpdateError({ reason: "Could not list Tabs server releases." }),
          ),
        );
      for (const channel of channels) {
        if (!tracks.has(channel)) {
          const version = newestCliReleaseVersion(releases, channel, platform);
          if (version) tracks.set(channel, version);
        }
      }
      if (tracks.size === channels.length || releases.length < 100) break;
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: "20 seconds",
      orElse: () =>
        Effect.fail(
          new ServerSelfUpdateError({ reason: "Timed out listing Tabs server releases." }),
        ),
    }),
  );

  return tracks;
});
