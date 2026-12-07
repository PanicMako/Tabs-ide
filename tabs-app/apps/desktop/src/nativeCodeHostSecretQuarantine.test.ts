import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NativeCodeHostSecretQuarantine } from "./nativeCodeHostSecretQuarantine";

describe("NativeCodeHostSecretQuarantine", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = FS.mkdtempSync(Path.join(OS.tmpdir(), "tabs-quarantine-"));
    file = Path.join(dir, "secret-quarantine.json");
  });
  afterEach(() => FS.rmSync(dir, { recursive: true, force: true }));

  it("keeps a deleted secret only when its ciphertext failed to decrypt", async () => {
    const q = new NativeCodeHostSecretQuarantine(file);
    q.noteDecryptFailure("bad");
    q.onStorageDelete("secret://a", "bad");
    q.onStorageDelete("secret://b", "good-but-signed-out");
    q.onStorageDelete("other://c", "bad");
    const storage = new Map<string, string>();
    const restored = await q.restore(storage, async () => "ok");
    expect(restored).toEqual(["secret://a"]);
    expect(storage.get("secret://a")).toBe("bad");
    expect(storage.has("secret://b")).toBe(false);
    expect(storage.has("other://c")).toBe(false);
  });

  it("restores only once decryption works again, and not over a newer login", async () => {
    const q = new NativeCodeHostSecretQuarantine(file);
    q.noteDecryptFailure("old");
    q.onStorageDelete("secret://a", "old");
    q.onStorageDelete("secret://b", "old");
    const storage = new Map<string, string>();
    expect(
      await new NativeCodeHostSecretQuarantine(file).restore(storage, async () => {
        throw new Error("keychain denied");
      }),
    ).toEqual([]);
    expect(storage.size).toBe(0);
    storage.set("secret://b", "new-login");
    const restored = await new NativeCodeHostSecretQuarantine(file).restore(
      storage,
      async () => "ok",
    );
    expect(restored).toEqual(["secret://a"]);
    expect(storage.get("secret://b")).toBe("new-login");
    expect(
      await new NativeCodeHostSecretQuarantine(file).restore(new Map(), async () => "ok"),
    ).toEqual([]);
  });

  it("ignores a corrupt side file and writes it owner-only", () => {
    FS.writeFileSync(file, "not json");
    const q = new NativeCodeHostSecretQuarantine(file);
    q.noteDecryptFailure("x");
    q.onStorageDelete("secret://a", "x");
    expect(JSON.parse(FS.readFileSync(file, "utf8"))).toEqual({ "secret://a": "x" });
    if (process.platform !== "win32") expect(FS.statSync(file).mode & 0o777).toBe(0o600);
  });
});
