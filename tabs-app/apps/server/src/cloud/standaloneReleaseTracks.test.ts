import { assert, it } from "@effect/vitest";
import { CLI_RELEASE_CHECKSUMS_FILE, cliArchiveFileName } from "@tabs/shared/cliRelease";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";

import { loadStandaloneReleaseTracks } from "./standaloneReleaseTracks.ts";

const release = (version: string, platform: "linux-x64" | "linux-arm64", draft = false) => ({
  tag_name: `v${version}`,
  draft,
  assets: [{ name: CLI_RELEASE_CHECKSUMS_FILE }, { name: cliArchiveFileName(version, platform) }],
});

it.effect(
  "finds stable and nightly Tabs server archives for the owning platform with one scan",
  () =>
    Effect.gen(function* () {
      const requests: string[] = [];
      const pages = [
        [
          { tag_name: "v3.0.0", assets: [{ name: "Tabs.dmg" }] },
          release("2.1.0", "linux-arm64"),
          release("2.0.1", "linux-x64", true),
          release("2.0.0", "linux-x64"),
          ...Array.from({ length: 96 }, () => ({ tag_name: "desktop-release" })),
        ],
        [release("2.1.0-nightly.20261128.5", "linux-x64")],
      ];
      const http = HttpClient.make((request) => {
        const body = pages[requests.length] ?? [];
        requests.push(request.url);
        return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body)));
      });
      const tracks = yield* loadStandaloneReleaseTracks("linux-x64", ["stable", "nightly"]).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      );
      assert.deepEqual(
        [...tracks],
        [
          ["stable", "2.0.0"],
          ["nightly", "2.1.0-nightly.20261128.5"],
        ],
      );
      assert.deepEqual(requests, [
        "https://api.github.com/repos/PanicMako/Tabs-ide/releases?per_page=100&page=1",
        "https://api.github.com/repos/PanicMako/Tabs-ide/releases?per_page=100&page=2",
      ]);
    }),
);

it.effect("returns no matching releases when the index only has desktop assets", () =>
  Effect.gen(function* () {
    const http = HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json([{ tag_name: "v3.0.0", assets: [{ name: "Tabs-linux.AppImage" }] }]),
        ),
      ),
    );
    const tracks = yield* loadStandaloneReleaseTracks("linux-x64", ["stable", "nightly"]).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );
    assert.equal(tracks.size, 0);
  }),
);

it.effect("reports a failed index request separately from an empty result", () =>
  Effect.gen(function* () {
    const http = HttpClient.make((request) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status: 403 }))),
    );
    const error = yield* Effect.flip(
      loadStandaloneReleaseTracks("linux-x64", ["stable"]).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      ),
    );
    assert.equal(error.reason, "Could not list Tabs server releases.");
  }),
);
