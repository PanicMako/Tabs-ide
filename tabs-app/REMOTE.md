# Remote Access Setup

Use this when you want to open Tabs from another device (phone, tablet, another laptop).

## CLI ↔ Env option map

The Tabs CLI accepts the following configuration options, available either as CLI flags or environment variables:

| CLI flag                | Env var               | Notes                                                                                |
| ----------------------- | --------------------- | ------------------------------------------------------------------------------------ |
| `--mode <web\|desktop>` | `TABS_MODE`           | Runtime mode.                                                                        |
| `--port <number>`       | `TABS_PORT`           | HTTP/WebSocket port.                                                                 |
| `--host <address>`      | `TABS_HOST`           | Bind interface/address.                                                              |
| `--base-dir <path>`     | `TABS_HOME`           | Base directory.                                                                      |
| `--dev-url <url>`       | `VITE_DEV_SERVER_URL` | Dev web URL redirect/proxy target.                                                   |
| `--no-browser`          | `TABS_NO_BROWSER`     | Disable auto-open browser.                                                           |
| `--auth-token <token>`  | `TABS_AUTH_TOKEN`     | WebSocket auth token. Use this for standard CLI and remote-server flows.             |
| `--bootstrap-fd <fd>`   | `TABS_BOOTSTRAP_FD`   | Read a one-shot bootstrap envelope from an inherited file descriptor during startup. |

> TIP: Use the `--help` flag to see all available options and their descriptions.

## Security First

- Always set `--auth-token` before exposing the server outside localhost.
  - When you control the process launcher, prefer sending the auth token in a JSON envelope via `--bootstrap-fd <fd>`.
    With `--bootstrap-fd <fd>`, the launcher starts the server first, then sends a one-shot JSON envelope over the inherited file descriptor. This allows the auth token to be delivered without putting it in process environment or command line arguments.
- Treat the token like a password.
- Prefer binding to trusted interfaces (LAN IP or Tailnet IP) instead of opening all interfaces unless needed.

## 1) Build + run server for remote access

Remote access should use the built web app (not local Vite redirect mode).

```bash
bun run build
TOKEN="$(openssl rand -hex 24)"
bun run --cwd apps/server start -- --host 0.0.0.0 --port 3773 --auth-token "$TOKEN" --no-browser
```

Then open on your phone:

`http://<your-machine-ip>:3773`

Example:

`http://192.168.1.42:3773`

Notes:

- `--host 0.0.0.0` listens on all IPv4 interfaces.
- `--no-browser` prevents local auto-open, which is usually better for headless/remote sessions.
- Ensure your OS firewall allows inbound TCP on the selected port.

## Connect over SSH from Tabs desktop

Build Tabs from a trusted checkout on the SSH host using the repository's documented Bun and Node.js versions. From its `tabs-app` directory:

```bash
bun run build
mkdir -p "$HOME/.local/bin"
ln -s "$PWD/apps/server/dist/bin.mjs" "$HOME/.local/bin/tabs"
```

Select **Add environment → SSH** in desktop Connections. Tabs finds the linked CLI in the remote shell's PATH or in `~/.local/bin`. You can also start the local desktop with `TABS_SSH_REMOTE_CLI` set to the absolute path of the built entry on the SSH host. Tabs checks the entry against the package manifest on the SSH host. The SSH connection uses the prebuilt files and dependencies on the host.

SSH reuses a running Tabs server with a loopback address in its runtime record. Set `TABS_HOME` in the remote login environment if that server was started with a custom `--base-dir`. Without a running server, Tabs starts a loopback-only server using the same remote home. Adding or reauthorizing an SSH connection needs the CLI to mint its pairing code.

The SSH bootstrap defaults to `~/.tabs`. For an older Tabs-only installation launched with a different data directory, explicitly set its existing home on the remote account. Leave any data managed by T3 Code in its own home.

## 2) Tailnet / Tailscale access

If you use Tailscale, you can bind directly to your Tailnet address.

```bash
TAILNET_IP="$(tailscale ip -4)"
TOKEN="$(openssl rand -hex 24)"
bun run --cwd apps/server start -- --host "$(tailscale ip -4)" --port 3773 --auth-token "$TOKEN" --no-browser
```

Open from any device in your tailnet:

`http://<tailnet-ip>:3773`

You can also bind `--host 0.0.0.0` and connect through the Tailnet IP, but binding directly to the Tailnet IP limits exposure.
