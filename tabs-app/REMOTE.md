# Remote access

Choose access separately on each machine that runs your threads. A connection goes in one direction. For example, adding a workstation on your laptop lets the laptop control that workstation. The workstation gets no access to the laptop’s threads.

| Goal                                 | Where to start                                                      | What the device gets                                                                |
| ------------------------------------ | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Control a machine in Tabs            | **Remote Machines → Add a machine** on the controlling desktop      | Projects, threads, files and terminals. Settings access is optional.                |
| Follow selected threads on a phone   | **Pair a phone → Shared threads only** on the computer running them | A browser view of explicit shares. Starts empty.                                    |
| Manage all threads in T3 Code Mobile | **Pair a phone → All threads** on the computer running them         | Experimental direct connection with project, thread, agent, file and review access. |

Thread history stays on the machine running the work. The command palette searches the current machine by default. Choose **All machines** to send a search to other connected machines. Each result identifies its machine.

**Disconnect** hides that machine’s work and keeps its project order and expansion state, even after a restart. **Remove** also forgets the connection and its saved project order. Both leave the threads on the machine running them.

## Switch customers

Start in **Personal**. It includes all saved machines and local projects, and it is where you pair new computers and phones.

1. Open **Settings → Remote Machines → Profiles** and choose **New profile**.
2. Name the customer. Turn on the remote machines and local projects you want to see, then choose **Create and switch**. You can start with an empty workspace. Each selected remote machine brings its projects and threads. New machines stay in Personal until you select them. New local projects you create while working in a customer profile also belong to that profile.
3. Use the profile menu in the tab bar or command palette to switch. You can also select a row in **Profiles**. Use its pencil to rename it, change its selections or delete the profile.

Tabs remembers open tabs and the last conversation per project for each profile. Switching disconnects excluded machines and attempts to restore previously connected machines when they become available again. Manually disconnected machines stay offline. Changing profiles does not end work on the remote host. If your saved dictation destination is excluded, choose another destination or switch back before recording.

Profiles organize work on this installation. They share provider accounts, project files, saved credentials and the local server. A project included in more than one profile has the same underlying threads in each. Anyone who can use this copy of Tabs can switch back to Personal or edit a profile. For access control, use separate system accounts and server permissions. Switching profiles leaves incoming phone access and thread shares unchanged.

## Make a computer reachable

1. Open **Settings → Remote Machines → This Mac** in the installed Tabs desktop app on the computer you want to reach.
2. For private HTTPS, sign both devices into the same Tailscale network. The computer needs the Tailscale CLI, MagicDNS and HTTPS certificates. Its network policy must allow the other device to reach TCP port `13773`.
3. Choose **Enable private access**. Tabs checks the HTTPS address against this installation before offering it for pairing. If another service already uses the port, Tabs leaves it alone.

The desktop switch runs Tailscale Serve until you turn it off, the backend stops or you quit Tabs. Enable it again after restarting. The computer must stay awake and reachable. Devices allowed by your tailnet can see the sign-in page and basic machine information. Thread access requires pairing. Keep the QR code, pairing link and one-time code private.

## Control another computer in Tabs

On the computer running the work, select **Computer** and **Run threads** for projects, agents, files, reviews and terminals. Choose **Full access** to include settings. Select **Make a pairing code**.

On the controlling desktop, open **Settings → Remote Machines → Add a machine**. Paste the pairing link or choose **Enter an address and code**. For **Full access**, enter the address and code separately and select **Request settings access**. Pairing in the other direction is optional.

To share individual threads with another Tabs computer, use **This Mac → Linked environments**. Enable links, make a code to read shared threads and redeem it using **Link environment** on the other computer. On the owner, choose **Share with device** on each thread. Linked machines can read these explicit shares. A separate code to run new threads also lets a link operate the threads it starts.

## Pair a phone

Start on the computer running the threads. Open **Settings → Remote Machines → Pair a phone** or choose **Phone** on **This Mac**. Use a reachable HTTPS address. Choose one of the options below, give the phone a recognizable name and select **Make phone QR code**. Pairing codes work once and normally expire after five minutes.

### Shared threads only

1. Scan with your phone’s camera and open the link in its browser. Allow cookies and bookmark the resulting `/phone` page. After restarting Tabs, enable private access again and use the same bookmark while the session is valid. To enter a code manually, open `/pair` on the same HTTPS address.
2. In Tabs on the owner, open a thread’s menu, choose **Share with device** and select the paired phone. Repeat for each conversation. The list refreshes automatically, or tap **Refresh shared threads**.
3. The phone can read the conversation and stop work. Switch the thread to **Supervised** on the computer to allow follow-ups, answers and approvals. Phone approvals apply to a single request. Review the requesting app and any warning before approving. These actions can cause the agent to change files or run commands. Only share with a trusted device.

The phone receives no project directory or general workspace connection. It cannot start another thread. Sharing a fork omits the parent’s inherited timeline. Content already quoted in a shared conversation, including tool output, may still contain private information.

### All threads in T3 Code Mobile

In **T3 Code Mobile**, choose **Connect locally instead** on the welcome screen. If you already use the app, open **Settings → Environments → Add environment**. Select **Scan QR code** inside the app or enter the HTTPS address and code. Repeat for each computer.

Only use this option on a trusted phone. It can run agents and edit files across the machine’s projects. It has no direct terminal or pairing administration permission.

Direct pairing is experimental. It uses T3 Code’s [private network connection](https://github.com/pingdotgg/t3code/blob/v0.1.17/docs/user/remote-access.md#pair-over-a-lan-or-private-network) and orchestration protocol 2. The upstream v0.1.17 client runtime was tested against a local Tabs server. Physical handsets, push notifications and T3 account or relay features have not been verified. The stock app expects the machine’s full thread list. Use the browser option for selected threads.

## Remove access

- For one conversation, open **Share with device → Remove access**. This closes the phone’s live stream for that thread.
- For a pending code, choose **Cancel phone code** or **Revoke** under **Waiting to be used**.
- For a paired phone or desktop, go to **This Mac → Paired devices → Sign out**. Reconnecting requires another code. Sessions normally last 30 days. Pairing a new browser session requires sharing the threads with that new session.
- **Turn off private access** stops the desktop’s Tailscale route. Paired devices can still use a different reachable address with valid credentials. Sign them out to revoke access.

## Connect over SSH from Tabs desktop

Build Tabs from a trusted checkout on the SSH host using the repository's documented Bun and Node.js versions. From its `tabs-app` directory:

```bash
bun run build
mkdir -p "$HOME/.local/bin"
ln -s "$PWD/apps/server/dist/bin.mjs" "$HOME/.local/bin/tabs"
```

Select **Remote Machines → Add a machine → Connect over SSH**. Tabs finds the linked CLI in the remote shell's PATH or in `~/.local/bin`. You can also start the local desktop with `TABS_SSH_REMOTE_CLI` set to the absolute path of the built entry on the SSH host. Tabs checks the entry against the package manifest on the SSH host. The SSH connection uses the prebuilt files and dependencies on the host.

SSH reuses a running Tabs server with a loopback address in its runtime record. Set `TABS_HOME` in the remote login environment if that server was started with a custom `--base-dir`. Without a running server, Tabs starts a loopback-only server using the same remote home. Adding or reauthorizing an SSH connection needs the CLI to mint its pairing code.

The SSH bootstrap defaults to `~/.tabs`. For an older Tabs-only installation launched with a different data directory, explicitly set its existing home on the remote account. Leave any data managed by T3 Code in its own home.

## Standalone server options

For a standalone server, build the web client and server and bind to loopback. Use the standalone Tailscale option only if you want that server to configure Serve. The desktop switch manages its own foreground route separately.

```bash
bun run build:desktop
node apps/server/dist/bin.mjs --host 127.0.0.1 --port 3773 --no-browser --tailscale-serve
```

`tabs pair` and `tabs auth pairing create` issue standard client codes, which include terminal access. Use the desktop phone controls for the narrower phone permissions. The server uses one-time pairing and session credentials. There is no `--auth-token` flag.

| CLI flag                          | Environment variable          | Purpose                              |
| --------------------------------- | ----------------------------- | ------------------------------------ |
| `--mode <web\|desktop>`           | `T3CODE_MODE`                 | Runtime mode                         |
| `--port <number>`                 | `T3CODE_PORT`                 | HTTP and WebSocket port              |
| `--host <address>`                | `T3CODE_HOST`                 | Listener address                     |
| `--base-dir <path>`               | `TABS_HOME`                   | Tabs data directory                  |
| `--dev-url <url>`                 | `VITE_DEV_SERVER_URL`         | Development web target               |
| `--no-browser`                    | `T3CODE_NO_BROWSER`           | Disable automatic browser opening    |
| `--bootstrap-fd <fd>`             | `T3CODE_BOOTSTRAP_FD`         | One-time launcher bootstrap envelope |
| `--tailscale-serve`               | `T3CODE_TAILSCALE_SERVE`      | Configure HTTPS on the tailnet       |
| `--tailscale-serve-port <number>` | `T3CODE_TAILSCALE_SERVE_PORT` | Tailscale HTTPS port                 |
