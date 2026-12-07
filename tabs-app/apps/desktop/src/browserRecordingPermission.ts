// Electron's registered WebContents stream IDs expire after ten seconds.
const SOURCE_LIFETIME_MS = 10_000;

export class BrowserRecordingPermission {
  private readonly grants = new WeakMap<object, number[]>();

  authorize(frame: object): void {
    const now = Date.now();
    const pending = this.grants.get(frame)?.filter((expiresAt) => expiresAt > now) ?? [];
    pending.push(now + SOURCE_LIFETIME_MS);
    this.grants.set(frame, pending);
  }

  consume(frame: object, mediaTypes: readonly string[] | undefined): boolean {
    // Electron includes a type for physical camera and microphone requests.
    // A tab stream has an explicit empty list.
    if (mediaTypes?.length !== 0) return false;

    const now = Date.now();
    const pending = this.grants.get(frame)?.filter((expiresAt) => expiresAt > now) ?? [];
    if (pending.length <= 1) {
      this.grants.delete(frame);
    } else {
      this.grants.set(frame, pending.slice(1));
    }
    return pending.length > 0;
  }
}
