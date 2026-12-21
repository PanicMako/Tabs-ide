import type { ProviderAuthResponse } from "@tabs/contracts";

export type AuthTerminalPacket = Extract<ProviderAuthResponse, { type: "terminal" }>;

/** The server publishes the end offset of a sliding transcript. A full buffer can change
 * without growing, and a reconnect can leave a gap larger than the entire buffer. */
export function authOutput(previous: number, output: string, offset = output.length) {
  const delta = offset - previous;
  const reset = delta < 0 || delta > output.length;
  return { offset, reset, data: reset ? output : delta > 0 ? output.slice(-delta) : "" };
}

function chunks(packet: AuthTerminalPacket) {
  if (packet.data.length <= 4096) return [packet];
  const result: AuthTerminalPacket[] = [];
  for (let start = 0; start < packet.data.length; ) {
    let end = Math.min(start + 4096, packet.data.length);
    // Don't split a non-BMP code point across PTY writes.
    if (end < packet.data.length && /[\uD800-\uDBFF]/u.test(packet.data.charAt(end - 1))) end--;
    result.push({ ...packet, data: packet.data.slice(start, end) });
    start = end;
  }
  return result;
}

export function authTerminalWriter(
  send: (packet: AuthTerminalPacket) => Promise<boolean>,
  fail: () => void,
) {
  const queue: AuthTerminalPacket[] = [];
  let bytes = 0;
  let closed = false;
  let sending = false;
  const close = () => {
    closed = true;
    queue.length = 0;
    bytes = 0;
  };
  const stop = () => {
    if (!closed) fail();
    close();
  };
  const drain = async () => {
    if (sending) return;
    sending = true;
    try {
      while (!closed && queue.length) {
        const packet = queue.shift()!;
        bytes -= packet.data.length;
        if (!(await send(packet))) {
          close();
          return;
        }
      }
    } catch {
      stop();
    } finally {
      sending = false;
    }
  };
  return {
    close,
    write(packet: AuthTerminalPacket) {
      if (closed) return;
      if (bytes + packet.data.length > 65536 || queue.length >= 256) {
        stop();
        return;
      }
      bytes += packet.data.length;
      queue.push(...chunks(packet));
      void drain();
    },
  };
}
