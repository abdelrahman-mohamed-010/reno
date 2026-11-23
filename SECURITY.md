# Security policy

Reno captures supported actions from linked project folders and uses the integrations configured in each deployment. This policy explains where that data goes and how to report a vulnerability.

## Reporting a vulnerability

Please **don't open a public issue**. Report it privately through [GitHub's private vulnerability reporting](https://github.com/abdelrahman-mohamed-010/reno/security/advisories/new).

Include what you found, how to reproduce it, and what an attacker could do with it. You'll get a first reply within 3 working days, and we'll keep you updated until it's fixed. Once a fix ships, we'll credit you in the advisory unless you'd rather not be named.

## Scope

In scope:

- The web app, the Convex backend (`convex/`), and the collector (`packages/cli`)
- How Reno stores, decrypts and uses integration tokens
- Anything that lets one account read or change another account's or workspace's data
- Undo, or any other action Reno takes on a connected service

Out of scope: problems that need an already-compromised device or Convex account, denial of service through volume alone, and findings from automated scanners without a working example.

## Supported versions

Security fixes go to the latest release on `main`. If you run your own copy, deploy again to pick them up.

## Where your data goes

- **Local setup.** `pnpm dev` runs the web app and Convex backend on your machine. The collector sends activity to the backend it was paired with.
- **Self-hosted setup.** Your configured Convex deployment stores the activity and integration credentials. Convex Cloud hosts the backend if you choose it. People with administrative access to that deployment can manage its data and settings.

The Reno maintainers do not receive activity or integration tokens from local or self-hosted installations. Installing the software does not grant them access to your device, deployment, or connected services.

## What Reno collects and uses

- **Collector data.** Linked folders can generate session start and end events and supported shell or MCP action records. Those records may include repository and branch names, selected tool arguments, details from tool results, and outgoing messages or comments. Redaction covers recognized secret formats. The collector does not scan source files or agent chat transcripts.
- **Integration credentials.** The backend encrypts stored integration tokens with `RENO_ENCRYPTION_KEY` and decrypts them server-side to call the connected service. A token's actual permissions depend on the scopes you granted. An optional Slack user token (Your Slack account) can post as you anywhere you can post, because Slack's `chat:write` user scope can't be narrowed; Reno only uses it to delete, edit or reply to messages it recorded the agent sending, after you confirm or a workflow you opted in does.
- **Calls to connected services.** Reno reads evidence using your configured integrations. It can send the Slack messages and emails your workflows ask for, and carry out supported writes you request, including Undo and Post correction.
- **AI claim checks.** When enabled, your backend sends captured text and relevant context, such as repository and issue references, to the AI provider you configured (Anthropic, Google, OpenAI, or an OpenAI-compatible server you choose), with your key, so it can extract claims. Reno checks the resulting claims against the connected tools.
