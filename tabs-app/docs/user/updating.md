# Updating provider tools

Open **Settings → About**. If several machines are connected, use **Provider update settings** to choose one. The choice applies to the two switches below it. You need permission to manage providers on that machine.

**Check for provider updates** lets Tabs look for newer versions. **Automatically update providers** starts off. Turning off checks pauses automatic updates. You can still turn automatic updates off while paused. If the machine disconnects, reconnect or choose a different machine before changing a setting.

## When Tabs can update a tool

Tabs waits until a supported release has stayed current for a full day on a running server. A restart starts a new waiting period. Replaced or withdrawn versions lose their place. Only package installations for which Tabs can request that exact version qualify. Custom paths with unknown ownership, native self-updaters and tools with no compatible update stay manual.

An automatic update waits for agents on the machine, including queued runs, approvals and background tasks. Accounts sharing a tool share the wait and the result. If an update fails, Tabs can retry once a day later. Switching off automatic updates prevents future attempts. An installer that has already started can finish even if the client disconnects.

Use **Review updates** to inspect available updates. When a tool is in use, finish the turn or answer its pending request and try again.
