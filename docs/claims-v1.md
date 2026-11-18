# Claim checks — v1 scope

[claims.md](claims.md) is the full design. v1 builds the parts that can be made complete and tested now. Everything else is listed as later, and the UI says so instead of guessing.

## In v1

- **Sources:** Slack messages, Linear comments and issue updates, GitHub PR and issue comments, PR title and body (create and edit). The agent’s final message to you is not checked.
- **Checks:** `pr.exists`, `pr.open`, `pr.merged`, `pr.closed`, `pr.ci_passed`, `pr.review_requested`, `pr.approved_by`, `pr.links_issue`, `pr.diff_contains`, `issue.done` (GitHub and Linear), `sentry.quiet`.
- **Anything else the model finds** (a deploy, a Jira ticket, what the diff does) is kept as an `unsupported` part with a plain description, so the statement is Partly verified or Can't tell, never silently True.
- **States:** Checking, Verified, Partly verified, Not true, Stopped holding, Can't tell. Every unchecked part carries its reason.
- **Attention:** Not true and Stopped holding raise Needs attention on the original item and reset its review. A claim rule can require review for every message with claims.
- **Notifications:** Not true and Stopped holding go to the workspace's Slack destination, as a thread reply when Reno already notified about that item. Repeats in one session alert once.
- **Corrections:** a fixed template per failed check, with Copy and one-click Post correction as a reply (Slack thread, Linear comment, GitHub comment).
- **UI:** claims inside the existing item, evidence collapsed, a claim chip on the feed row, claim settings on the Capture rules page.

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
- `--body-file` is never read, as for comments. Inline bodies, including heredocs, are captured.
- No session summary line yet ("6 of 8 statements held"). Each item shows its own summary in the Claims section.
