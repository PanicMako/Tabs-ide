# Updating provider tools

Open **Settings → About**. If several machines are connected, use **Provider update settings** to choose one. The choice applies to the two switches below it. You need permission to manage providers on that machine.

**Check for provider updates** lets Tabs look for newer versions. **Automatically update providers** starts off. Turning off checks pauses automatic updates. You can still turn automatic updates off while paused. If the machine disconnects, reconnect or choose a different machine before changing a setting.

## Check now and review

Choose **Check providers now** in **Update everything** to look for releases on connected machines where you can manage providers and checks are enabled. You’ll see a result for each machine. A tool that can’t report a version may need a manual check. Checking doesn’t install anything, refresh model lists or read account limits.

Choose **Review updates** to see the machine, current version and available version for each installation. Accounts that share a tool appear together. Clear the checkbox for anything you want to leave alone. **Review update** on a provider card opens just that installation.

If you add, replace or reconfigure an account in the group while an update is waiting, run the check again and review the new list. Each account must confirm the same release for automatic updates. If a connected server can only verify one account, update that server before using shared updates.

Tabs runs one installer at a time on each machine. Other machines can finish independently. If a connection drops, check the installed version before trying again. If you also selected a Tabs update, the desktop restarts last. A failed provider update postpones the restart.

Dismissing a release notice leaves the update in **Review updates**. A newer version can notify you again.

## When Tabs can update a tool

Tabs waits until a supported release has stayed current for a full day on a running server. A restart starts a new waiting period. Replaced or withdrawn versions lose their place. Eligible installations include supported package managers and the private Codex and Antigravity runtimes managed by Tabs. Tabs must be able to request the exact version. Custom paths with unknown ownership, native self-updaters and tools with no compatible update stay manual.

An automatic update waits for agents on the machine, including queued runs, approvals and background tasks. Accounts sharing a tool share the wait and the result. If an update fails, Tabs can retry once a day later. Switching off automatic updates prevents future attempts. An installer that has already started can finish even if the client disconnects.

Tabs checks the account, installation and release again before updating a reviewed tool. If anything changes while you wait, reopen the review. When a tool is in use, finish the turn or answer its pending request and try again.

For a managed runtime, Tabs downloads and verifies a separate copy before changing the active version. Older copies can still serve existing sessions. If a different CLI takes precedence on the machine, Tabs stops offering the managed update for that account.

## Native update channels

For **Claude Code**, Tabs checks the stable or latest channel configured for the server’s native installation. An administrator’s settings take precedence. A package manager can supply a different version. Tabs leaves custom launchers and unrecognized wrappers alone.

For **fx**, Tabs checks standalone installations that the server user owns and can write to, and Homebrew’s `fx-agent` formula. Updates require Linux or macOS 15 or later on x64 or Arm64. Manage development builds and other package managers on the host.

For **Muse Code**, Tabs recognizes the default shell launcher on the machine’s search path. It checks the stable or canary channel and compares release revisions as well as the base version. A normal status check never asks the launcher to update. On Windows or with a custom launcher, update Muse on the host.

Native updaters choose their own download. Tabs checks the channel again before starting and verifies the version that actually runs afterward. If it can’t confirm the release, check the tool on the machine before retrying.

For **Codex**, a standalone install follows the native Codex release channel and uses the home that owns the executable. Changing the account’s login directory doesn’t move the installation. **Grok** also uses its installation home for native updates. For **Pi**, use the original installer if you have a standalone build, a custom update hook or a pinned version.

## Package managers

Tabs follows the executable on the selected machine. It checks the installation folder and the package manager before offering an update. Accounts using the same installation share the result. If you have two copies, check which one your account runs before updating.

- **Homebrew** checks the prefix and the installed formula or cask. Private taps and hosts with updates disabled use local metadata. A public tap can see a new release before the next local refresh.
- **npm, pnpm, Bun and Vite+** can offer a different version from the public registry. Tabs asks the selected manager which release it can install. An offline or ambiguous answer can leave the update unavailable.
- **mise** can update a supported tool that follows `latest`. A pinned version stays pinned. **MacPorts, WinGet and Chocolatey** installations stay under your control.
- **OpenCode and Kilo** accounts that connect to an existing server leave upgrades to that server’s administrator. Install **Factory Droid** through Factory’s installer.

## Install a missing CLI

Open **Settings → Providers** and choose **Install** next to a missing tool. For another machine, choose it in **Accounts and agents** first. Check the account and machine in the confirmation window. Expand **Installer command** to inspect or copy the command for that machine’s operating system.

Tabs checks for an existing CLI before it runs the official installer for Claude Code, Codex or Antigravity. Other accounts on that machine can use the same CLI. For Google’s Antigravity installer, confirming also allows a private runtime if the command cannot provide a compatible CLI. Tabs repairs an existing private runtime in place. Managed ChatGPT accounts use their own Codex setup.

Choose **Cancel installation** to stop the current operation. Closing the window leaves the installation running. After reconnecting, use **Refresh models** to check the result. Cancellation cannot undo changes a vendor script already made.

Custom executable paths stay under your control. Install those tools yourself or clear the path in account settings. For an older server, follow the manual instructions on that machine. Removing a managed runtime never uninstalls a vendor’s CLI.
