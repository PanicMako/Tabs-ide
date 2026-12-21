# Usage and limits

Open **Settings → Usage & Limits → Usage**. Choose **Tokens** to see the amount of work or **API cost** to estimate its value at API rates. Your subscription bill can differ. The **Limits** tab shows the allowances reported by your accounts.

## Connect a CLIProxyAPI hub

1. Open **Settings → Providers → Usage connections**. You can also search Settings for **CLI proxy** or open **Usage & Limits → Limits**.
2. Choose the machine that can reach your hub. If only one is connected, Tabs uses that machine. Select **Connect CLIProxyAPI**.
3. Paste the server URL or management panel address. **Use local address** fills in `http://127.0.0.1:8317` on the selected machine. Use HTTPS across a network. Tabs keeps a reverse proxy path such as `/team` and removes the panel suffix.
4. Enter the **Management key** or choose a configured vault. Add an optional label and select **Connect**. The row shows the account count or a connection error.

The hub reports Codex, Claude and Grok quotas. Connecting it leaves model routing unchanged. To send prompts through the proxy, configure the provider separately with its API endpoint and a client API key. For example, a Claude account can set `ANTHROPIC_BASE_URL` in its environment. Keep the management key out of the agent’s environment.

Choose the same machine in **Usage & Limits → Limits** to see session, weekly and monthly windows. A missing window means the source did not report it. **Refresh** requests new readings. Automatic hub checks run at most once every five minutes for an unchanged connection. Use `/usage-limits` in a thread to see the selected provider’s limits. Tabs can match an explicit provider address to a hub, including its path, and use the model lists the hub reports.

Switch a connection off to pause polling. **Edit** changes its label or credential. Add another connection to change the address. Removing a connection deletes its saved key from the selected machine and leaves external vault entries and hub accounts alone. If you disconnect the machine, reconnect or select another one to continue. **Use reset** spends a Codex reset credit after confirmation.

## Connect an HTTP quota source

Choose **Add HTTP source** in the same section. Enter the final GET endpoint and an optional bearer token or vault reference. Keep credentials out of the URL. Tabs rejects redirects. The endpoint should return a version 1 JSON document like this one.

```json
{
  "version": 1,
  "accounts": [
    {
      "id": "studio",
      "label": "Studio plan",
      "providerInstanceId": "codex_work",
      "windows": [
        {
          "id": "month",
          "kind": "monthly",
          "label": "Monthly allowance",
          "usedPercent": 32,
          "resetsAt": "2027-01-01T00:00:00Z"
        }
      ]
    }
  ]
}
```

Give each account a unique ID and each window a unique ID within its account. Use `session`, `weekly`, `monthly` or `other` for the kind. Enter a percentage from 0 through 100. Omit `resetsAt` if the reset time is unknown. Include `providerInstanceId` to show the quota in that account’s thread report. Standalone budgets appear in **Limits** without an agent login. The response must arrive within 10 seconds and fit in 1 MiB.

## How cost is calculated

Tabs uses a custom price first, then a valid charge reported by the provider, then the published rates it can match to the model. An unknown price leaves the tokens in the totals. A reported zero can be a real charge of $0. Negative amounts are ignored.

For a long prompt, input includes cache reads and writes. Where the provider reports one total for several model calls, Tabs uses the average prompt size per call to choose a pricing tier. It uses separate rates for faster service and one-hour cache writes when they are available. Reasoning tokens count once as part of output.

A cache hit saves the difference between the regular input price and the cache read price. If a published table omits that read price, Tabs estimates the cost at the input rate and leaves savings unknown for those tokens.

## Custom rates

Select **Prices** by the model list. Enter a model ID and USD per million input and output tokens. You can also enter cache read and write prices. For a custom rate, a blank cache price uses the input price. Enter `0` for a free category. Removing the custom price restores normal pricing when you next read usage.

## Combine model IDs

Use **Map to** when a preview name and a stable model should share a price and appear as one entry. For example, enter `cedar-preview` in **Model ID** and `cedar` in **Map to**. Filters match the original ID before Tabs combines usage. The target’s rate replaces a custom price on the preview. Clearing the mapping restores automatic pricing unless you also enter rates. A mapping can point to another mapping, provided the chain never loops back.

**Apply to** starts with the machine serving the Usage page. You can choose other connected machines before you edit. Each requires permission to change settings. A **Mixed** field keeps its own value on each machine until you change it. If only some saves succeed, **Retry failed saves** leaves the successful machines alone. Reopen **Prices** after reconnecting or changing profiles.

**Known rates only** means some cached input had no published read rate. **Unavailable** means Tabs could not estimate any savings for the cached input. A known zero is shown as $0.00.
