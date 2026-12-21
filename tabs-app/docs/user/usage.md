# Usage and limits

Open **Settings → Usage & Limits → Usage**. Choose **Tokens** to see the amount of work or **API cost** to estimate its value at API rates. Your subscription bill can differ. The **Limits** tab shows the allowances reported by your accounts.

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
