# Build and verify a Tabs server archive

Run these commands from `tabs-app` on the native release host. The target comes
from the Node binary that runs the builder. Build and smoke on Darwin arm64,
glibc Linux arm64 and x64, and Windows arm64 and x64. Each target needs a
separate output directory.

Use the official standalone Node 24 distribution for that target. Pin the
exact patch version, verify the distribution against Node's release checksums,
and record the binary's SHA-256 and the accompanying `LICENSE`. The builder
also takes the `dist/cli.js` entry from `postject@1.0.0-alpha.6`, already pinned
in the workspace lockfile through the desktop build tools. Use the same Node,
postject, Bun and libarchive versions when comparing rebuilds. Byte comparisons
use the same built server dist and resolved production dependency tree. The Linux build
requires `bsdtar`. macOS and Windows use their system `tar`.

Prepare the web, server and host resource monitor with the normal workspace
build, `bun run build --filter=tabs`. The server bundle's package version must
match the requested archive version. Use the release version from the build
inputs. Archive assembly stages the existing server dist including its client
and monitor, and preserves the chunks and workers beside the SEA executable.

Generate a manifest into a standalone directory outside the workspace. Resolve
and review its Bun lockfile once for the release inputs and retain it for
rebuilds. Install the stage using the Bun version in the manifest with
`bun install --production --frozen-lockfile --linker hoisted` from that
directory. The host-specific ffi-rs and fff packages must be present. Keep the
directory self-contained so tar can extract it on another machine.

```sh
node scripts/build-server-archive.ts manifest --version "$tabs_version" > "$tabs_stage/package.json"

node scripts/build-server-archive.ts build \
  --version "$tabs_version" \
  --dependencies-from "$tabs_stage" \
  --output-dir "$tabs_artifacts" \
  --node-sha256 "$tabs_node_sha256" \
  --node-license "$tabs_node_license" \
  --postject "$tabs_postject_cli"

node scripts/smoke-server-archive.ts \
  --archive "$tabs_archive" \
  --expect-version "$tabs_version"
```

Use `--dist-dir` if the normal server build output is staged elsewhere.
When Linux Node links libatomic, pass the native `libatomic.so.1` as
`--libatomic` and its license and source attribution as `--libatomic-notice`.
The builder requires `patchelf` in this case and checks that the executable
finds the bundled copy. Also verify Linux artifacts on the oldest supported
glibc host and test Linux arm64 on a 64 KiB-page system. Validate startup on a
clean native Windows machine for each architecture. The macOS executable is
ad hoc signed for local smoke verification. Distribution signing and macOS
notarization require the release team's signing inputs.

The smoke verifies the SHA-256 before extraction, runs the extracted executable
with an empty `PATH` and an isolated home, checks the exact version, and compares
the HTTP response with the bundled web client. On POSIX it starts the actual
service launcher with the pinned runtime directory and waits for the server it
supervises. On Windows it starts `serve` directly.

Each output directory contains the archive and a one-row
`tabs-server-SHA256SUMS`. The release checksum asset is the concatenation of
the verified rows, one for each archive shipped. Generate the final checksums
from the final archive bytes if distribution signing changes those bytes.
