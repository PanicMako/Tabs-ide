import { EnvironmentId, ThreadId, type DesktopPreviewTunnelAccessRequest } from "@tabs/contracts";
import type { BrowserWindow, Session } from "electron";
import { createHash } from "node:crypto";
import * as http from "node:http";
import * as net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DesktopLoopbackTunnel,
  isTunnelEndpointPort,
  lsofConnectionOwner,
  parseSocks5Connect,
  procTcpConnectionOwner,
} from "./LoopbackTunnel";

const envRemote = EnvironmentId.make("ssh:devbox");
const threadA = ThreadId.make("thread-a");

function createFakeSession() {
  const setProxy = vi.fn(async () => undefined);
  const closeAllConnections = vi.fn(async () => undefined);
  const onBeforeRequest = vi.fn();
  const session = {
    setProxy,
    closeAllConnections,
    webRequest: { onBeforeRequest },
  } as unknown as Session;
  return { session, setProxy, closeAllConnections, onBeforeRequest };
}

function createFakeWindow(onAccess: (requestId: string, request: unknown) => void): BrowserWindow {
  return {
    isDestroyed: () => false,
    webContents: {
      id: 17,
      send: (_channel: string, payload: { requestId: string }) => {
        onAccess(payload.requestId, payload);
      },
    },
  } as unknown as BrowserWindow;
}

/** Minimal RFC 6455 binary WebSocket echo/HTTP server for self-contained Node tests. */
function startFakeTunnelWsServer(): Promise<{ port: number; close: () => Promise<void> }> {
  const sockets = new Set<net.Socket>();
  const server = http.createServer((_req, res) => {
    res.writeHead(426);
    res.end();
  });

  server.on("upgrade", (req, socket: net.Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    let buffer = Buffer.alloc(0);
    const sendFrame = (opcode: number, payload: Buffer) => {
      if (socket.destroyed || socket.writableEnded) return;
      const header =
        payload.length < 126
          ? Buffer.from([0x80 | opcode, payload.length])
          : Buffer.from([0x80 | opcode, 126, payload.length >> 8, payload.length & 0xff]);
      socket.write(Buffer.concat([header, payload]));
    };

    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const opcode = buffer[0]! & 0x0f;
        const masked = (buffer[1]! & 0x80) !== 0;
        let payloadLen = buffer[1]! & 0x7f;
        let offset = 2;
        if (payloadLen === 126) {
          if (buffer.length < 4) return;
          payloadLen = buffer.readUInt16BE(2);
          offset = 4;
        }
        const maskLen = masked ? 4 : 0;
        if (buffer.length < offset + maskLen + payloadLen) return;
        const mask = masked ? buffer.subarray(offset, offset + 4) : null;
        const payload = Buffer.from(
          buffer.subarray(offset + maskLen, offset + maskLen + payloadLen),
        );
        if (mask) {
          for (let i = 0; i < payload.length; i++) {
            payload[i] = payload[i]! ^ mask[i % 4]!;
          }
        }
        buffer = buffer.subarray(offset + maskLen + payloadLen);

        if (opcode === 0x08) {
          sendFrame(0x08, Buffer.alloc(0));
          socket.end();
          return;
        }
        if (payload.toString("utf8").startsWith("HEAD ")) {
          sendFrame(
            0x02,
            Buffer.from("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"),
          );
          sendFrame(0x08, Buffer.alloc(0));
          socket.end();
          return;
        }
        sendFrame(0x02, payload);
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as net.AddressInfo;
      resolve({
        port: addr.port,
        close: () =>
          new Promise<void>((done) => {
            for (const sock of sockets) sock.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

async function socksConnect(
  socksPort: number,
  targetHost: string,
  targetPort: number,
): Promise<{ status: number; socket: net.Socket }> {
  const socket = net.createConnection({ host: "127.0.0.1", port: socksPort });
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("error", reject);
  });

  const readBytes = (expectedMin: number) =>
    new Promise<Buffer>((resolve, reject) => {
      let buf = Buffer.alloc(0);
      const onData = (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length >= expectedMin) {
          socket.off("data", onData);
          socket.off("error", onErr);
          resolve(buf);
        }
      };
      const onErr = (err: Error) => {
        socket.off("data", onData);
        reject(err);
      };
      socket.on("data", onData);
      socket.on("error", onErr);
    });

  socket.write(Buffer.from([5, 1, 0]));
  const greeting = await readBytes(2);
  expect(greeting[0]).toBe(5);
  expect(greeting[1]).toBe(0);

  const hostBytes = Buffer.from(targetHost, "ascii");
  const portBytes = Buffer.alloc(2);
  portBytes.writeUInt16BE(targetPort, 0);
  socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, hostBytes.length]), hostBytes, portBytes]));
  const reply = await readBytes(10);
  return { status: reply[1] ?? 0xff, socket };
}

describe("LoopbackTunnel", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0)) await fn();
  });

  it("parses SOCKS5 CONNECT requests strictly and refuses non-loopback targets", () => {
    expect(parseSocks5Connect(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, 0x0b, 0xb8]))).toMatchObject({
      port: 3000,
    });
    expect(
      parseSocks5Connect(
        Buffer.from([5, 1, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0x10, 0x00]),
      ),
    ).toMatchObject({ port: 4096 });
    expect(parseSocks5Connect(Buffer.from([5, 1, 0, 1, 192, 168, 1, 10, 0, 80]))).toEqual({
      refusal: 0x02,
    });
    const domain = Buffer.from("example.com", "ascii");
    expect(
      parseSocks5Connect(
        Buffer.concat([Buffer.from([5, 1, 0, 3, domain.length]), domain, Buffer.from([0, 80])]),
      ),
    ).toEqual({ refusal: 0x02 });
  });

  it("matches macOS lsof and Linux /proc/net/tcp socket owners", () => {
    const lsofOut = "p100\nu501\nn127.0.0.1:51234->127.0.0.1:4444\n";
    expect(
      lsofConnectionOwner(
        lsofOut,
        { address: "127.0.0.1", port: 51234 },
        { address: "127.0.0.1", port: 4444 },
      ),
    ).toBe(501);
    expect(
      procTcpConnectionOwner(
        ["  0: 0100007F:C822 0100007F:115C 01 0:0 0:0 0 1000 0 1 0 0 0 0 -1\n"],
        { address: "127.0.0.1", port: 51234 },
        { address: "127.0.0.1", port: 4444 },
      ),
    ).toBe(1000);
  });

  it("identifies tunnel endpoint ports so SSH forwards are never self-tunneled", () => {
    expect(isTunnelEndpointPort("ws://127.0.0.1:59001/api/preview/tunnel", 59001)).toBe(true);
    expect(isTunnelEndpointPort("ws://127.0.0.1:59001/api/preview/tunnel", 4000)).toBe(false);
  });

  it("refuses unauthorized or un-scoped ports and never falls back to client localhost on disconnect", async () => {
    const localBait = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end("client-local-bait");
    });
    await new Promise<void>((r) => localBait.listen(0, "127.0.0.1", r));
    cleanups.push(() => new Promise((r) => localBait.close(() => r())));
    const baitPort = (localBait.address() as net.AddressInfo).port;

    let accessUrl: string | null = null;
    let tunnel!: DesktopLoopbackTunnel;
    const window = createFakeWindow((requestId) => {
      tunnel.respondAccess({ requestId, endpointUrl: accessUrl }, 17);
    });
    tunnel = new DesktopLoopbackTunnel({
      getWindow: () => window,
      checkOwnConnection: async () => true,
    });
    cleanups.push(() => tunnel.dispose());

    const { session, setProxy } = createFakeSession();
    // Configure remote partition bound ONLY to port 4000 (not baitPort!).
    await tunnel.configureRemotePartition(session, "persist:tabs-browser:remote:ssh%3Adevbox:p1", {
      environmentId: envRemote,
      target: { environmentId: envRemote, threadId: threadA, port: 4000 },
    });
    expect(setProxy).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "fixed_servers",
        proxyBypassRules: "*,<-loopback>,169.254.0.0/16,fe80::/10",
      }),
    );

    const socksPort = tunnel.getPartitionPortForTesting(
      "persist:tabs-browser:remote:ssh%3Adevbox:p1",
    )!;
    const wrongPort = await socksConnect(socksPort, "localhost", baitPort);
    expect(wrongPort.status).toBe(0x02);
    wrongPort.socket.destroy();

    const binding = {
      environmentId: envRemote,
      target: { environmentId: envRemote, threadId: threadA, port: baitPort },
    };
    await expect(
      tunnel.configureRemotePartition(
        session,
        "persist:tabs-browser:remote:ssh%3Adevbox:p1",
        binding,
      ),
    ).rejects.toThrow("different binding");
    const replacement = createFakeSession();
    await tunnel.configureRemotePartition(replacement.session, "remote-replacement", binding);
    const replacementPort = tunnel.getPartitionPortForTesting("remote-replacement")!;
    const disconnected = await socksConnect(replacementPort, "localhost", baitPort);
    expect(disconnected.status).toBe(0x01);
    disconnected.socket.destroy();
    await tunnel.releasePartition("remote-replacement");
    expect(tunnel.getPartitionPortForTesting("remote-replacement")).toBeNull();
  });

  it("keeps an immutable companion grant and invalidates it on a listener change", async () => {
    const wss = await startFakeTunnelWsServer();
    cleanups.push(() => wss.close());
    const requests: DesktopPreviewTunnelAccessRequest[] = [];
    let tunnel!: DesktopLoopbackTunnel;
    const window = createFakeWindow((requestId, raw) => {
      const request = raw as DesktopPreviewTunnelAccessRequest;
      requests.push(request);
      const endpointUrl = `ws://127.0.0.1:${wss.port}/api/preview/tunnel?threadId=${threadA}&terminalId=term&port=${request.port}&pid=${request.pid}&wsTicket=tkt`;
      tunnel.respondAccess({ requestId, endpointUrl }, 17);
    });
    tunnel = new DesktopLoopbackTunnel({
      getWindow: () => window,
      checkOwnConnection: async () => true,
    });
    cleanups.push(() => tunnel.dispose());
    const { session, closeAllConnections } = createFakeSession();
    const target = {
      environmentId: envRemote,
      threadId: threadA,
      terminalId: "term",
      port: 4000,
      pid: 5000,
      companionPorts: [{ port: 4001, pid: 5001 }],
    };
    const partition = "remote-companions";
    await tunnel.configureRemotePartition(session, partition, { environmentId: envRemote, target });
    const socksPort = tunnel.getPartitionPortForTesting(partition)!;
    const unapproved = await socksConnect(socksPort, "localhost", 4002);
    expect(unapproved.status).toBe(0x02);
    unapproved.socket.destroy();
    expect(requests).toEqual([]);
    const primary = await socksConnect(socksPort, "localhost", 4000);
    const companion = await socksConnect(socksPort, "localhost", 4001);
    expect(primary.status).toBe(0x00);
    expect(companion.status).toBe(0x00);
    expect(
      requests.map(({ threadId, terminalId, port, pid }) => [threadId, terminalId, port, pid]),
    ).toEqual([
      [threadA, "term", 4000, 5000],
      [threadA, "term", 4001, 5001],
    ]);
    await expect(
      tunnel.configureRemotePartition(session, partition, {
        environmentId: envRemote,
        target: { ...target, companionPorts: [{ port: 4001, pid: 9999 }] },
      }),
    ).rejects.toThrow("different binding");
    const closed = [primary.socket, companion.socket].map(
      (socket) => new Promise<void>((resolve) => socket.once("close", () => resolve())),
    );
    await tunnel.invalidate({ environmentId: envRemote, threadId: threadA, port: 4001 });
    await Promise.all(closed);
    expect(closeAllConnections).toHaveBeenCalled();
    const denied = await socksConnect(socksPort, "localhost", 4000);
    expect(denied.status).toBe(0x02);
    denied.socket.destroy();
  });

  it("refuses to configure sessions after the tunnel is disposed", async () => {
    const tunnel = new DesktopLoopbackTunnel({ getWindow: () => null });
    const { session, setProxy } = createFakeSession();
    await tunnel.dispose();
    await expect(
      tunnel.configureRemotePartition(session, "remote-part", {
        environmentId: envRemote,
        target: null,
      }),
    ).rejects.toThrow("tunnel is unavailable");
    expect(setProxy).not.toHaveBeenCalled();
  });

  it("tunnels authorized thread port over WebSocket, probes readiness, and tears down on invalidate", async () => {
    const wss = await startFakeTunnelWsServer();
    cleanups.push(() => wss.close());
    const endpointUrl = `ws://127.0.0.1:${wss.port}/api/preview/tunnel?threadId=${threadA}&port=4000&wsTicket=tkt`;

    let tunnel!: DesktopLoopbackTunnel;
    const window = createFakeWindow((requestId) => {
      tunnel.respondAccess({ requestId, endpointUrl: "ws://invalid.example/" }, 18);
      tunnel.respondAccess({ requestId, endpointUrl }, 17);
    });
    tunnel = new DesktopLoopbackTunnel({
      getWindow: () => window,
      checkOwnConnection: async () => true,
    });
    cleanups.push(() => tunnel.dispose());

    const { session, closeAllConnections } = createFakeSession();
    const target = { environmentId: envRemote, threadId: threadA, port: 4000 };
    await tunnel.configureRemotePartition(session, "remote-part", {
      environmentId: envRemote,
      target,
    });

    const socksPort = tunnel.getPartitionPortForTesting("remote-part")!;
    const conn = await socksConnect(socksPort, "localhost", 4000);
    expect(conn.status).toBe(0x00);

    const echoed = new Promise<string>((resolve) => {
      conn.socket.once("data", (chunk) => resolve(chunk.toString("utf8")));
    });
    conn.socket.write("ping-remote");
    expect(await echoed).toBe("ping-remote");

    const readiness = await tunnel.probeReadiness({
      url: "http://localhost:4000/",
      timeoutMs: 2000,
      remoteEnvironmentId: envRemote,
      remoteTarget: target,
    });
    expect(readiness.state).toBe("ready");
    expect(readiness.httpStatus).toBe(200);

    // Disconnection invalidates open sockets and drops authorized target while keeping proxy fail-closed.
    const socketClosed = new Promise<void>((resolve) => conn.socket.once("close", () => resolve()));
    await tunnel.invalidate({ environmentId: envRemote });
    await socketClosed;
    expect(closeAllConnections).toHaveBeenCalled();

    const afterInvalidate = await socksConnect(socksPort, "localhost", 4000);
    expect(afterInvalidate.status).toBe(0x02);
    afterInvalidate.socket.destroy();
  });
});
