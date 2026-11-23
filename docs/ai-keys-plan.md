# AI providers and keys

**Status: step 1 is built** (any AI through server settings). Step 2, team keys, comes with [Teams](teams-plan.md) and
Reno Cloud.

## How other products do it

Most products include AI in the plan and some also let you bring your own key:

- **Included, with a limit.** GitHub Copilot includes AI credits per seat; Sentry Seer is a flat price per contributor.
- **Included, or your own key.** Zed, Cursor and Raycast. With your own key you pay the AI company directly, and your
  data falls under your own agreement with it. Admins set spend limits (Zed's organization-wide limit, GitHub's
  budgets).

What this means for Reno:

| Who runs Reno | Where the AI comes from |
| --- | --- |
| Self-hosted (open source, today) | The server's own key, in its settings |
| Reno Cloud, free | A small monthly allowance on Reno's key |
| Reno Cloud, teams | AI included per seat with a spend limit the admin sets, or the team's own key |

## Step 1: any AI through server settings (built)

- **One engine, the AI SDK.** Claim reading and Ask Reno go through it ([model/ai.ts](../convex/model/ai.ts)), and it
  supports:
  - Anthropic, Google and OpenAI;
  - any OpenAI-compatible server (DeepSeek, OpenRouter, Groq, Ollama and others).
- **One key for both jobs**, set with `RENO_AI_PROVIDER`, `RENO_AI_KEY`, `RENO_AI_MODEL` and `RENO_AI_BASE_URL`
  ([self-hosting](self-hosting.md#ai)). Servers set up with `ANTHROPIC_API_KEY` or `GOOGLE_GENERATIVE_AI_API_KEY` keep
  working unchanged.
- **The engine takes the provider, model and key as inputs.** It doesn't read the settings itself. One function,
  `aiSetup`, picks them, so step 2 adds a source there without touching the engine.
- **Setup:**
  - `pnpm dev` asks which AI to use the first time, and remembers a skip;
  - the deploy script says when no AI is set.
- **Usage is counted per workspace** in `aiUsage`, ready for team usage and team limits.
- **The limit:** `RENO_AI_MONTHLY_CALLS` per person per month:
  - defaults to 5,000;
  - takes any number, or `unlimited`;
  - keeps the default when the value is a typo;
  - when reached, the message names the setting to raise.
- **Fixed on the way:**
  - a message stuck on "Checking…" when the AI went away or claim checks were turned off;
  - Claim rules naming Gemini whatever the server used;
  - Ask Reno only working with a Gemini key.

### How claims are read on every provider

| Provider | Request |
| --- | --- |
| Anthropic | Structured output (`output_config.format`) at medium effort, instructions cached |
| Google | `responseJsonSchema`, temperature 0 |
| OpenAI and compatible servers | Chat Completions with a JSON schema, not strict: Reno's schema has optional fields, which strict mode refuses |
| A compatible server that refuses a schema | Asked again for plain JSON, with the shape written in the instructions |

`groundStatements` checks every answer the same way, whatever the provider, so a field a model invents or leaves out is
dropped. `pnpm eval:claims` compares models on the same cases; it spends real API calls.

### Safety

- **Model names:** Anthropic's and Google's go into request paths, so they allow only `[\w.-]`. Others also allow `:`
  and `/`, for names like `llama3.1:8b`.
- **Compatible server addresses:**
  - a backend on this machine (`pnpm dev`) reaches whatever the machine can, such as Ollama;
  - a hosted backend reaches only public `https://` addresses, never private, loopback, link-local or internal ones;
  - no redirects are followed;
  - no user name or password in the address.
- **Keys never appear in error text or logs.** A provider's message is cleaned of the key before it is logged or shown.
- **Who sees which AI is used:** only signed-in people (`system/config.ai`). The public config query only says
  whether claim checks are available.

## Step 2: team keys (with Teams and Reno Cloud)

**Which key Reno uses:**
1. The team's key.
2. Reno Cloud's included allowance, or the server's key when self-hosted.
3. None: claim checks and Ask Reno say how to add one.

**Setting the team key:** Settings → Integrations → AI. Admins pick a provider, model, key (and address for a
compatible server), plus a monthly spend limit. The key is:
- saved only after a test passes: a sample message must come back as a `pr.merged` claim;
- encrypted like integration tokens;
- never returned to the browser.

**What the team sees:** usage per member and per workspace, from `aiUsage`.

**Edge cases to handle then:**
- **A key replaced while a message is being read** doesn't take the old key's error: status updates carry a revision.
- **A key the server can't decrypt** (its encryption key changed) says "save it again".
- **Removing the team key** falls back to the next source.
- **Deleting a team** removes its key.

**Personal keys for each member** are only useful in their Personal workspace, so they wait until someone asks for them.
