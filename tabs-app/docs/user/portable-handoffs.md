# What carries over when you switch

Choosing another account can send earlier messages to that account. To start
fresh in the same thread, enter `/clear` before your next message. Earlier
messages remain visible in Tabs. You can cancel the fresh start until you send.

## Conversation history

Tabs resumes a compatible session when possible. Otherwise it gives the new
session a selection of earlier messages. The same applies when a provider
cannot resume a fork. The selection favors the original request, recent
instructions and replies, the latest command result and changed file paths.
It can include work from an interrupted turn.

Tabs keeps your new message intact. It leaves out private reasoning, raw tool
state and the contents of past attachments. Attach files again when the next
account needs them. For long conversations, Tabs includes references to omitted
messages that an agent with thread access can look up. Repeat any essential
constraints in your new message.

## When a session is full

If a resumed session lacks room for the handoff, Tabs checks whether a fresh
session will fit. If it will, Tabs starts one. If background tasks are still
running, let them finish or stop them before retrying. If the new message and
its attachments are too large, shorten the message, remove attachments or
choose a model with a larger context window.

## Set a history limit

Set `TABS_CONTEXT_HANDOFF_TOKEN_CAP` on the machine that runs the agent and
restart its server. The default is 16,000 tokens. Tabs clamps the value to
1,024–64,000 and accepts `T3CODE_CONTEXT_HANDOFF_TOKEN_CAP` as a fallback.
The history allowance is four bytes per token up to 64,000 bytes.

Without a reported model window, Tabs assumes 128,000 tokens. It budgets one
token per UTF-8 byte for new text, 8,192 per image and 4,096 per other file.
Without a measured session size, it estimates saved text at four bytes per
token and reserves at least a quarter of the window or 16,000 tokens for
work, whichever is larger. With a measured size it reserves 16,000 tokens.
The reserve never exceeds half the window, rounded up.
