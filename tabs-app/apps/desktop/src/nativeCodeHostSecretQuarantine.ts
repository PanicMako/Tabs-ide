import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import * as Path from "node:path";

const SECRET_PREFIX = "secret://";
const MAX_ENTRIES = 256;

type QuarantineEntries = Record<string, string>;

/**
 * Upstream Code deletes a stored login when its ciphertext cannot be decrypted.
 * On macOS that happens after an update whenever the app's code signature changes
 * (the Keychain key for "Tabs Safe Storage" is no longer readable), and the
 * deletion is permanent even if access returns later. This keeps the ciphertext
 * of such secrets aside, and puts it back once it decrypts again. Only values
 * that already failed to decrypt are kept, so signing out still deletes for good.
 * The side file holds the same ciphertext that was in storage, nothing more.
 */
export class NativeCodeHostSecretQuarantine {
  private readonly failedCiphertexts = new Set<string>();

  constructor(private readonly filePath: string) {}

  /** Call when decrypting `ciphertext` failed. */
  noteDecryptFailure(ciphertext: string): void {
    this.failedCiphertexts.add(ciphertext);
  }

  /** Call for every key deleted from storage; keeps undecryptable secrets aside. */
  onStorageDelete(key: string, currentValue: string | undefined): void {
    if (!key.startsWith(SECRET_PREFIX) || currentValue === undefined) return;
    if (!this.failedCiphertexts.has(currentValue)) return;
    const entries = this.read();
    if (!(key in entries) && Object.keys(entries).length >= MAX_ENTRIES) return;
    entries[key] = currentValue;
    this.write(entries);
  }

  /**
   * Puts quarantined secrets back into `storage` when they decrypt again. Secrets
   * the user has since replaced by signing in again are dropped from quarantine.
   * Returns the keys restored.
   */
  async restore(
    storage: Map<string, string>,
    decrypt: (ciphertext: string) => Promise<string>,
  ): Promise<string[]> {
    const entries = this.read();
    const restored: string[] = [];
    let changed = false;
    for (const [key, ciphertext] of Object.entries(entries)) {
      if (storage.has(key)) {
        delete entries[key];
        changed = true;
        continue;
      }
      try {
        await decrypt(ciphertext);
      } catch {
        continue;
      }
      storage.set(key, ciphertext);
      delete entries[key];
      restored.push(key);
      changed = true;
    }
    if (changed) this.write(entries);
    return restored;
  }

  private read(): QuarantineEntries {
    try {
      const value: unknown = JSON.parse(readFileSync(this.filePath, "utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) return {};
      const entries: QuarantineEntries = {};
      for (const [key, ciphertext] of Object.entries(value)) {
        if (key.startsWith(SECRET_PREFIX) && typeof ciphertext === "string") {
          entries[key] = ciphertext;
        }
      }
      return entries;
    } catch {
      return {};
    }
  }

  private write(entries: QuarantineEntries): void {
    mkdirSync(Path.dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.tmp`;
    writeFileSync(temporaryPath, JSON.stringify(entries), { encoding: "utf8", mode: 0o600 });
    renameSync(temporaryPath, this.filePath);
    try {
      chmodSync(this.filePath, 0o600);
    } catch {
      // Best effort on platforms without POSIX modes.
    }
  }
}
