# Claim checks — v1 scope

[claims.md](claims.md) is the full design. v1 builds the parts that can be made complete and tested now. Everything else is listed as later, and the UI says so instead of guessing.

## In v1

- **Sources:** Slack messages, Linear comments and issue updates, GitHub PR and issue comments, PR title and body (create and edit). The agent’s final message to you is not checked.
- **Checks:** `pr.exists`, `pr.open`, `pr.merged`, `pr.closed`, `pr.draft`, `pr.files_count`, `pr.ci_passed`, `pr.review_requested`, `pr.approved_by`, `pr.links_issue`, `pr.diff_contains`, `repo.file_contains`, `commit.touches`, `branch.contains`, `issue.done` (GitHub and Linear), `issue.state` (Linear), `reno.posted`, `sentry.quiet`.
- **Anything else the model finds** (a deploy, a Jira ticket, what the diff does) is kept as an `unsupported` part with a plain description, so the statement is Partly verified or Can't tell, never silently True.
- **States:** Checking, Verified, Partly verified, Not true, Stopped holding, Can't tell. Every unchecked part carries its reason.
- **Attention:** Not true and Stopped holding raise Needs attention on the original item and reset its review. A claim rule can require review for every message with claims.
- **Notifications:** Not true and Stopped holding go to the workspace's Slack destination, as a thread reply when Reno already notified about that item. Repeats in one session alert once.
- **Corrections:** a fixed template per failed check, with Copy and one-click Post correction as a reply (Slack thread, Linear comment, GitHub comment).
- **UI:** claims inside the existing item, evidence collapsed, a claim chip on the feed row, claim settings on the Capture rules page.

## Reading a message

- **Model:** the server's AI (`RENO_AI_PROVIDER`: Anthropic, Google, OpenAI or an OpenAI-compatible server), or `claude-haiku-5-5` with `ANTHROPIC_API_KEY` and otherwise Gemini on servers set up earlier. Every provider gets the same JSON schema; the instructions are cached between calls on Claude.
- **Every statement, with its kind:** claim (true now), local (only the agent's machine knows, such as "tests pass locally"), condition, plan, reference, progress or question. Only claims are checked. A local result is shown as not checkable, and the rest are skipped: checking "the gap is ENG-41" as "ENG-41 is done" is how false alarms happen.
- **Long messages** (up to 20,000 characters) are read in parts split between paragraphs, so nothing after the first few thousand characters is lost.
- **Context:** the message it replies to (a Slack thread's earlier message, the Linear comment a reply is under), the pull request the agent opened in the session, and where the agent posted before.
- **A pull request description written with `--body-file`** is read from GitHub after the pull request is opened or edited, since the collector never reads the person's files.

## Linking a statement to its subject

- A pull request number must be written in the message. A number that only appears elsewhere in the session is never used: it could be an older pull request of the same session.
- A message that names no pull request ("CI is green now") is about the one pull request the agent opened in this session, if there is exactly one.
- A short repository name ("mobile PR #43", or "mobile #43" for a repository Reno has seen) finds the repository by name.
- A check linked from the session or by a short name never ends Not true: when it fails, the link may be what's wrong, so it is Can't tell with the reason.
- A bare `#43` with no repository anywhere stays unlinked.

## Timing

- The first run is within seconds of the message, and a failure is confirmed by a second run about two minutes later before it counts. CI checks keep looking for about an hour.
- A Not true statement is looked at again for a day (after 1, 6 and 24 hours). If it became true, the evidence says so ("Became true later"), and the statement stays Not true: it was false when the agent said it.
- A message still Checking 40 minutes after it was sent (a dropped job, a stuck retry) is read once more.

## Being careful

- `pr.diff_contains` found only in test files is weak evidence: the statement is Partly verified, not Verified.
- `repo.file_contains` and `reno.posted` never fail: code can be written many ways, and Reno not seeing a post doesn't mean it didn't happen.
- `issue.state` fails only for a state the team really has, and never for a negated state.
- A person is matched by profile name, or by a part of their login when the profile has no name ("Dana" is `dana-qa`). Two matches are Can't tell.

## `sentry.quiet` in v1

Without Vercel checks, "the fix went live" is the PR merge time. When the statement has no PR, it is the statement time, which only fits issues the agent resolved directly. A PR that never merges within 72 hours ends as "Fix never merged" (unavailable), not failed.

## Later

- Conditions and watches ("needs Mike's look before it merges").
- Evidence review (`pr.addresses`), the light AI code check.
- `deploy.ready` (Vercel) and `pr.touches`.
- Corrections taken back by the agent, and PR-body edits closing earlier statements.
- Branch lookup for statements that name no PR. v1 links only from the text and the session.

## Built differently from the full design

- Claims are stored in a new `statements` table. The retired `claims` table keeps its old shape until its rows expire.
- No session summary line yet ("6 of 8 statements held"). Each item shows its own summary in the Claims section.
