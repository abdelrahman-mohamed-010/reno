# Your own AI keys

**Status: plan, phase 1 in progress.** Today one AI key, set on the server, reads claims for every account, and Ask Reno
only works with a Gemini key. This plan lets each person add their own key, for one workspace or for all of theirs, with
the AI provider and model of their choice.

## Decisions

1. **Keys belong to people, not to the server.** Each workspace can have its own key, and each account can have one key
   for all of its workspaces. The server's key, set in its environment, stays as the last fallback and can be switched
   off for everyone.
2. **One key does both jobs:** reading claims and Ask Reno.
3. **Four kinds of provider:** Anthropic, Google, OpenAI, and any OpenAI-compatible server (Ollama, LM Studio, OpenRouter
   and others) at an address the person enters.
4. **A key is saved only after a test passes.** The test reads a sample message and checks that the answer has the
   exact shape Reno needs. A model that can't do that would list wrong claims, which breaks "no false alarms".
5. **The key never goes back to the browser.** It is sent once, encrypted on the server, and only used by the server.
6. **Teams later:** a workspace key becomes the team's key, with no redesign (see [Teams](teams-plan.md)).

## Which key Reno uses

For a message in a workspace, or Ask Reno in a workflow of that workspace:

1. **The workspace's own key.**
2. **The account's key for all workspaces.**
3. **The server's key** (`ANTHROPIC_API_KEY` or `GOOGLE_GENERATIVE_AI_API_KEY`), unless the server turned sharing off
   with `RENO_SHARE_SERVER_AI_KEY=false`.
4. **None:** claims aren't read, Ask Reno is off, and both say how to add a key. Nothing is marked "Checking…".

Picking the key and counting the call happen in one transaction, so a key removed or replaced at that moment can't be
half used.

## What is stored

A new table, `aiKeys`, one row per key:

| Field | Meaning |
| --- | --- |
| `userId` | Whose key it is |
| `everywhere` | `true` for the account's key for all workspaces. Needed because the Personal workspace is stored as "no workspace", so "no workspace" can't also mean "every workspace" |
| `workspaceId` | The workspace, for a workspace key (empty for Personal and for an account key) |
| `provider` | `anthropic`, `google`, `openai` or `compatible` |
| `model` | The model name |
| `baseUrl` | Only for `compatible`: the server's address, such as `http://localhost:11434/v1` |
| `encryptedKey` | Encrypted with AES-GCM and `RENO_ENCRYPTION_KEY`, like integration tokens. May be empty for a local server that needs no key |
| `keyHint` | The last four characters, to show which key is saved |
| `monthlyCalls` | The most calls this key may make in a month |
| `error`, `checkedAt` | The last problem, and when the key last worked |

There is at most one workspace key per workspace and one account key per person. Saving again replaces it.

Usage is counted per month (UTC) in `aiUsage`, which gains an optional `keyId`. The server key is counted per person
as today (`RENO_AI_MONTHLY_CALLS`). Every usage row keeps `userId`, so deleting an account removes it.

## Calling the providers

| Provider | Claim reading | Ask Reno |
| --- | --- | --- |
| Anthropic | Today's call, given the key and model instead of reading the environment | AI SDK `@ai-sdk/anthropic` |
| Google | Today's call, given the key and model | AI SDK `@ai-sdk/google` (today's) |
| OpenAI | Chat Completions with a JSON schema answer format | AI SDK `@ai-sdk/openai` |
| OpenAI-compatible | The same request at the person's address | AI SDK `@ai-sdk/openai-compatible` |

Claim reading keeps the two calls that work today, tuned for Claude and Gemini, so their results don't change. OpenAI
and compatible servers get one shared call. The answer is checked by `groundStatements` as today, so a field a model
leaves out or invents is dropped.

**Defaults:** Anthropic `claude-haiku-5-5`, Google `gemini-3.1-flash-lite`. OpenAI and compatible servers need a model
name, because there is no safe default.

## Safety

- **Storage:** encrypted. Queries the browser reads return only the provider, model, hint, status and usage.
- **Model names:** Gemini's model goes into the request address, so it must match `[\w.-]{1,80}`. Other providers send
  it in the body and allow `:` and `/`, for names like `llama3.1:8b` and `vendor/model`.
- **Addresses** (OpenAI-compatible only), checked when saving and again before every call:
  - must be `https://`, or `http://` only when the Reno backend itself runs on the same machine (its own address is
    `localhost` or `127.0.0.1`, as with `pnpm dev`);
  - never a private, loopback, link-local or metadata address on a backend that isn't local, so a server can't be
    pointed at its own network (server-side request forgery);
  - no redirects are followed;
  - no user name or password in the address.

  A host name that resolves to a private address can't be caught without resolving it ourselves; hosted Reno will
  switch addresses off (`RENO_AI_CUSTOM_ENDPOINTS=false`) until requests go through an outbound proxy.
- **Requests:** 60-second timeout, answers over 1 MB are refused, and the key is removed from any error text before it
  is logged or shown.
- **Limits:**
  - each key has a monthly limit, 1 to 100,000 calls, default 1,000;
  - tests are limited to 10 an hour per person and don't count toward the monthly limit;
  - Ask Reno keeps its hourly message limit.
- **Who can change a key:** only its owner. Teams later add roles.

## The test before saving

The test sends a short sample message (`acme/web#42 is merged and CI is green`) with its session, and expects at least
one claim with a `pr.merged` check on `acme/web#42`. Anything else is refused with a reason:

- the key was rejected;
- the model wasn't found;
- the server didn't answer;
- the model's answer isn't in the format Reno needs.

Ask Reno also needs a model that can use tools. That isn't tested when saving; if a model can't, Ask Reno says so.

## Errors after saving

- **Key rejected (401 or 403), or model not found (404):** the key is marked with the problem, which shows in Settings →
  Integrations → AI, and the message says "Your AI key was rejected. Replace it in Settings → Integrations → AI." Reno
  doesn't retry.
- **Rate limit (429), or the server didn't answer or returned something unreadable:** retried as today, up to 5 times
  over about 30 minutes. Each try counts as a call.
- **The problem is cleared** by the next call that works.
- **Status updates only apply to the same key that was used.** A key replaced while a message was being read doesn't
  inherit the old key's error.
- **Reno can't decrypt the key** (the server's encryption key changed): "Reno can't read the saved AI key. Save it
  again."

## In the app

**Settings → Integrations → AI**, a row next to GitHub and Slack. Its status is one of:
- Workspace key
- Account key
- Server key
- Not set
- Needs attention

The modal shows:
- **Which key this workspace uses now, and why.**
- **The form:**
  - provider;
  - model, pre-filled where there's a default;
  - the address, for a compatible server only;
  - the API key (optional for a compatible server);
  - the monthly limit;
  - **Use for all my workspaces**, which saves it as the account key.
- **This month's calls against the limit.**
- **Test and save, and Remove.** Removing a workspace key falls back to the account key, then the server's.
- **Where message text goes:** "Message text is sent to Anthropic to find the claims", naming the provider in use.

Other places that change:
- **Settings → Claim rules:** "Unavailable" becomes "Add an AI key in Integrations to check claims", with a link.
  Today's text says message text goes to Google Gemini even when the server uses Anthropic; it will name the provider
  in use.
- **Ask Reno:** "needs an AI key" links to the same place, and works with every provider.

## Bugs this fixes on the way

- **A message can stay "Checking…" forever.** The sweep re-reads stuck messages, but if the key was removed meanwhile,
  `queueClaims` returns before it changes anything. It will say "Claim checks need an AI key" instead.
- **The Claim rules text names Google Gemini even when the server's key is Anthropic's.**
- **Ask Reno is off on a server with only an Anthropic key.** `aiConfigured` only looks for a Gemini key.

## Code that changes

| Today | After |
| --- | --- |
| `claimsConfigured()` and `aiConfigured()` read the environment: [queue.ts](../convex/claims/lib/queue.ts) `markChecking`, [review.ts](../convex/claims/review.ts) `recheck`, [config.ts](../convex/system/config.ts), [builder.ts](../convex/workflows/builder.ts) `state`, `send` | `aiAvailable(ctx, scope)` resolves the key for that workspace |
| `reserveAi(userId)` counts per person against the server's limit | `reserveAi(userId, workspaceId)` resolves the key, checks its limit, counts the call and returns what to call |
| `readWithClaude` and `readWithGemini` read keys from the environment | They take the resolved key and model; `readWithOpenAi` is added for OpenAI and compatible servers |
| `aiFailure` names environment variables | It names the setting to fix, for the key that was used |
| `builderAgent()` always uses Google | It builds the model for the resolved provider |
| Account and workspace deletion | Also delete AI keys |

## Tests

- **Which key:** workspace before account before server before none. A Personal workspace key and an account key never
  mix. Sharing off ignores the server key.
- **Storage:** the key is encrypted, and no query the browser can call returns it.
- **Limits:** usage counts per key; the limit stops calls and says so; a new month starts again.
- **Errors:** 401 marks the key and doesn't retry; a call that works clears the error; a replaced key doesn't get the
  old one's error; a key that can't be decrypted says so.
- **Providers:** each request has the right shape, with fetch faked, including OpenAI-compatible at a local address.
- **Addresses:** refused on a backend that isn't local: private, loopback and link-local addresses, `http://`, user
  names in addresses, redirects. Allowed on a local backend: `localhost`.
- **The test before saving:** passes on a good answer, refuses a bad one with the reason.
- **Removal:** removing a key falls back; deleting a workspace or an account removes its keys.
- **The stuck "Checking…" fix:** a message the sweep finds with no key available says so.
- **Ask Reno:** available with any saved key; uses that workspace's key.
- **End to end:** add a key in Settings, see the status, remove it.

## Order of work

**Phase 1 (now):**
- the `aiKeys` table, picking the key, limits, errors;
- the four providers for claims and Ask Reno;
- the AI row in Integrations;
- the three bug fixes;
- docs: [self-hosting](self-hosting.md), [claims](claims.md), [using Reno](using-reno.md), SECURITY.md.

**Later:**
- **Hosted Reno:** turn custom addresses off until requests go through an outbound proxy, and supply a default key on
  paid plans.
- **Teams:** the workspace key becomes the team's key, set by admins; a member's own account key is used only in
  their Personal workspace.
- **A separate model for Ask Reno,** if one model can't do both jobs well.
