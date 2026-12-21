# Claude accounts and model routes

## Separate a subscription from a router

In **Settings → Accounts and agents**, add another Claude account on the
machine that will run it. Give it a distinct name, color and configuration
directory. Keep the directory separate from your subscription login. See
[Provider sign-in](provider-sign-in.md) for the available connection methods.

For a Claude-compatible router, use the account’s environment variables.
Set `ANTHROPIC_BASE_URL` to the endpoint the router documents. For example,
OpenRouter uses `https://openrouter.ai/api`. If the service requires a token,
store `ANTHROPIC_AUTH_TOKEN` as a secret. Clear an inherited
`ANTHROPIC_API_KEY` when the router requires the token on its own.

A local endpoint may work without a token. **Ready** means the CLI initialized.
The check sends no prompt, so access to a specific model is confirmed on use.
Tabs also offers OpenRouter as a separate provider.

## Choose the model for a checkout

Open the composer’s model picker and choose the account first. A gateway
model can appear under the name Claude Code reports even if several family
aliases point to it. For an unlisted ID, see
[Custom models and defaults](composer.md#custom-models-and-defaults).

On Bedrock or Vertex, the picker can show the familiar model name while Tabs
sends the alias or backend ID the CLI accepts. Tabs compares the account and
checkout settings before reusing that route. If the checkout overrides a
family, Tabs keeps the explicit model ID. Changing a setting in one checkout
doesn't alter the routes in another. After changing an endpoint, refresh the
account to pick up its model list.
