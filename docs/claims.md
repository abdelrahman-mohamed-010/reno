# Claim checks — design

Status: draft v2 for review. Nothing here is built yet.

## 1. Goal

When Claude Code tells someone that work is done, Reno checks every statement against the systems that can prove it, keeps watching for a while, and pulls you in only when something doesn't hold.

> Run agents with full permissions. Reno reads every report the agent writes in your name, checks each statement against GitHub, CI, Vercel, Sentry and Linear, and tells you when one isn't true, stops being true, or a promise is about to be broken.

Three rules decide every trade-off below:

1. **A false alarm is worse than a missed claim.** Reno calls a statement false only when provider data contradicts it. Anything uncertain is "Can't tell" and stays quiet.
2. **AI understands, data decides.** The model reads free text and plans the checks. Facts fetched from provider APIs decide the result. Where judgment is needed (does this diff handle the 403?), the model may only point at evidence, and its verdict alone never raises an urgent alert.
3. **Flexible, not keyword-based.** Claims aren't matched against a word list. The model breaks any statement into the facts it asserts and maps each one to checks from a fixed library. A statement the library can't check is shown as "Can't tell", not forced into a type.

## 2. Worked example

The agent posts this in Slack:

> @Fahad all three are up:
> #308 is merged. Your round 7 note (403 on refetch) is pinned in https://github.com/acme/web/pull/309
> Export carries the list's totals source (F-1387): https://github.com/acme/web/pull/310
> Brief reads calls_answered and calls_ai_answered (F-1388): https://github.com/acme/web/pull/311
> @Muhammad Razi #310 and #311 are on you for review. #311 adds the split to the brief footer, so the wording needs a look from Mike before it merges.

Reno extracts:

| # | Statement (quote) | Checks | Judged by |
|---|---|---|---|
| 1 | "all three are up" | `pr.open` on #309, #310, #311 | Data |
| 2 | "#308 is merged" | `pr.merged` #308 | Data |
| 3 | "round 7 note (403 on refetch) is pinned in #309" | `pr.open` #309, then `pr.addresses` #309 with "a 403 on refetch is handled" | Data, then evidence review |
| 4 | "Export carries the list's totals source (F-1387): #310" | `pr.links_issue` #310 ↔ F-1387, then `pr.addresses` #310 with "export uses the list's totals source" | Data, then evidence review |
| 5 | "Brief reads calls_answered and calls_ai_answered (F-1388): #311" | `pr.links_issue` #311 ↔ F-1388, `pr.diff_contains` #311 ["calls_answered", "calls_ai_answered"] | Data |
| 6 | "#310 and #311 are on you for review" (to Razi) | `pr.review_requested` #310 and #311 from "Muhammad Razi" | Data |
| 7 | "#311 adds the split to the brief footer" | `pr.addresses` #311 with "the brief footer shows the split" | Evidence review |
| 8 | "needs a look from Mike before it merges" | **Watch:** if #311 merges, `pr.approved_by` "Mike" must hold at merge time | Data, when the event happens |

Results the user might see:

- 1, 2, 5, 6: True within two minutes.
- 3: True. The diff adds a 403 branch in the refetch handler, and the evidence line is quoted.
- 7: **Doubtful.** The diff changes `BriefFooter.tsx` but adds no split. Shown in the review list, not urgent.
- 8: Watching. If #311 merges with no approval from Mike, it becomes **Broken** and an urgent DM goes out.

## 3. Where claims come from

Any text the agent writes for a person.

| Source | Audience | Captured today |
|---|---|---|
| Slack message | Others | Yes, `content` |
| Linear comment, issue update (text and new state) | Others | Text yes, new state no |
| GitHub PR or issue comment | Others | Yes, except `--body-file` |
| **GitHub PR title and body** (create and edit) | Others | **No** |
| **GitHub issue title and body** (create) | Others | **No** |
| **Final message to you** (Stop hook `last_assistant_message`) | You | **No**, Stop is ignored |

Commit messages are left out of v1. Their claims are covered by the PR that contains them.

### Collector changes

- PR create and edit: capture `--title`, `--body` and `--body-file` for `gh pr create` / `gh pr edit`, and `title` / `body` for GitHub MCP `create_pull_request` / `update_pull_request`. Record the returned PR number and URL.
- Issue create: the same for `gh issue create` and MCP `create_issue`.
- `--body-file`: read the file the agent pointed at, up to 5,000 characters, after redaction. Skip anything that isn't a regular file under 64 KB. The agent wrote the file to publish it, so this adds no new exposure.
- Linear `update_issue` / `save_issue`: record the requested state in `refs.state`.
- Slack: record Slack user IDs that are mentioned (`<@U123>`) so the model can resolve "@Fahad" without guessing.
- Stop hook: install it again, but send only `last_assistant_message` (5,000 characters, redacted) with a new `kind: 'report'`. Old collectors that still send `kind: 'stop'` keep being dropped.

## 4. The check library

The model can only plan checks from this library. Each check has a fixed meaning, a fixed API call, and a fixed result: **holds**, **fails**, **pending** or **unavailable**.

### Data checks (deterministic)

| Check | Arguments | Holds when | Fails when | API |
|---|---|---|---|---|
| `pr.exists` | repo, pr | PR found | 404 with access confirmed | GitHub pulls |
| `pr.open` | repo, pr | state `open` (draft counts, but is shown) | closed or merged | GitHub pulls |
| `pr.merged` | repo, pr | `merged` | closed unmerged, or still open after the grace period | GitHub pulls |
| `pr.closed` | repo, pr | state `closed` | still open after the grace period | GitHub pulls |
| `pr.ci_passed` | repo, pr or commit | all checks on the pinned commit succeeded | any check fails or times out | GitHub check-runs and combined status |
| `pr.review_requested` | repo, pr, person | the person is a requested reviewer, or has already reviewed | neither | GitHub pulls (requested reviewers and reviews) |
| `pr.approved_by` | repo, pr, person | latest review from the person is `APPROVED` | latest is `CHANGES_REQUESTED`, or none at merge time (watch) | GitHub reviews |
| `pr.links_issue` | repo, pr, issue key | key in title, body, branch or a commit message, or the Linear issue lists the PR | none of them | GitHub pulls and commits, Linear attachments |
| `pr.diff_contains` | repo, pr, terms[] | every term appears in added lines | any term missing from added lines (see note below) | GitHub pull files |
| `pr.touches` | repo, pr, path hints[] | a changed file path matches a hint | no changed path matches | GitHub pull files |
| `issue.done` | issue key | Linear `completed` / `canceled`, or GitHub `closed` | open after the grace period, or reopened | Linear GraphQL, GitHub issues |
| `issue.state` | issue key, state name | the current state name matches | a different state after the grace period | Linear GraphQL |
| `deploy.ready` | repo, commit, environment | a READY deployment contains the commit on that environment | the deployment for that commit is ERROR or CANCELED; or no deployment at window end, for **explicit production claims on a matching project only** | Vercel deployments, GitHub compare |
| `sentry.quiet` | Sentry issue, since | no new events after `since` + 15 min | new events after that | existing `checkIssue` |
| `message.sent` | none | the action itself succeeded | the action failed | Reno's own action record |

Notes:

- `pr.diff_contains` matches added lines, case-sensitive, for identifiers like `calls_ai_answered`. It also accepts the term in the PR's removed lines when the statement is about removal. The model sets `removed: true` for that.
- `pr.ci_passed` pins the commit: the last push in the session before the statement, or else the PR head at first check. A later push doesn't change which commit the statement was about. No CI configured → the check is dropped, not failed.
- `deploy.ready` only runs when the connected Vercel project is linked to the same GitHub repo. Otherwise it is unavailable. Environment `unspecified` holds on any target.
- People (`person`): the model may only resolve a name to a GitHub login listed on that PR (requested reviewers, reviewers, assignees, and their profile names). No confident match → unavailable, never failed.

### Evidence review (model-assisted, rare)

| Check | Arguments | Result |
|---|---|---|
| `pr.addresses` | repo, pr, expectation (one sentence) | **supports**, **contradicts** or **unclear**, each with quoted evidence lines |

This is Reno's light code review. It only runs when a statement makes a concrete claim about what code does and no data check can settle it, as in examples 3, 4 and 7. Most claims never need it: "fixed" doesn't mean "review the code".

- Input: the PR title and body, the list of changed files, and patch hunks for files that match the expectation, capped at 20 KB. Hunks are ranked by overlap with the expectation's words and by `pr.touches` hints.
- The model must quote changed lines that support or contradict the expectation. A result without a valid quote (an exact line from the supplied patch) becomes **unclear**.
- **contradicts** sets the statement to **Doubtful**, not False. It goes into the review list with the evidence, but never sends an urgent DM. Only data checks can make a statement False.
- At most 3 evidence reviews per text and 30 per session. Over the limit → unclear.

## 5. Extraction (AI)

### Input

- The text, its source, destination, audience and time.
- Session context, bounded to the last 50 actions: repo, branch, PRs opened, merged, commented on or edited (number, URL), pushes (branch, commit), deployments, Sentry issues resolved, Linear issues updated.
- Mentioned Slack users (ID and display name) when the source is Slack.

### Output (schema-enforced JSON)

```
statements: [{
  quote,                     // exact substring of the text
  kind: 'claim' | 'condition' | 'correction',
  meaning,                   // one plain sentence: what is asserted
  checks: [{ name, args }],  // from the library only; empty = not checkable
  combine: 'all',            // every check must hold (v1 has no 'any')
  confidence                 // 0..1
}]
```

- **claim:** asserts something is true now ("#308 is merged").
- **condition:** a promise or rule about the future ("needs a look from Mike before it merges", "won't merge until CI is green"). It becomes a watch (section 7).
- **correction:** takes back an earlier statement ("Update: the deploy failed"). It closes matching open statements from the same session as **Corrected**.

### Validation (code, after the model)

A statement is dropped unless all of these hold:

1. `quote` appears in the text exactly, ignoring case and whitespace.
2. Every check name is in the library and its arguments validate: PR numbers are positive integers, issue keys match `ABC-123`, repos are `owner/name`, terms are 2–80 characters, and expectations are one sentence of at most 200 characters.
3. Every PR, issue, commit or Sentry ID in the arguments appears in the text, in a URL in the text, or in the session context. **The model can't invent a subject.**
4. `confidence` ≥ 0.7.
5. At most 15 statements and 40 checks per text.

Statements with `checks: []` are kept as **Can't tell** with the model's `meaning`, so the user sees that Reno read them and couldn't verify them.

### Ignored on purpose

The model is told to skip these:

- Future or hoped-for states ("should pass", "will deploy"), unless phrased as a condition.
- Local-only results: "tests pass locally", and plain "tests pass" with no CI, checks, pipeline or build wording. Agents usually say that after a local run.
- Opinions and effort ("cleaner", "refactored").
- Claims about someone else's work, unless the agent states it as current fact ("#308 is merged" is checked whoever merged it).
- Questions and negations ("is CI green?", "not merged yet").

### Linking when the text names no subject

"Fixed the bug" with no PR:

1. The PR the agent opened or pushed to in this session on the current branch.
2. Otherwise the open PR whose head branch is the session branch (one GitHub lookup).
3. Otherwise no subject. Checks needing one are dropped, and with none left the statement is Can't tell.

The model may propose a link from the session context, but these rules decide it. The UI shows why: "Linked to PR #42 because the agent opened it in this session."

### "Fixed" and other outcome words

These words are not types. The model expands them into checks based on what can be linked and what the text says:

| Text says or implies | Checks added |
|---|---|
| A PR or commit is linked | `pr.ci_passed` |
| "merged", "in main", "shipped", or a deploy is mentioned | `pr.merged` |
| "live", "deployed", "on prod" | `deploy.ready` with the stated environment |
| A Sentry issue is linked (named, or resolved by the agent in this session) | `sentry.quiet` with `since` = when the fix went live (section 6) |
| A Linear or GitHub issue is linked | `issue.done` when the text says it is closed or done |
| A concrete code behaviour is described ("handles the 403") | `pr.addresses` |

A fix still in review ("fixed in #42, ready for review") gets only `pr.ci_passed`, and `sentry.quiet` waits. No Sentry issue is fine: that check isn't added.

### Prompt-injection safety

The text is untrusted: an agent may quote an issue with instructions in it. The model only fills the schema, the output is validated, and nothing it returns is run or fetched as a URL. Evidence review sees only patches fetched by Reno.

### Cost filter for final reports

The Stop hook fires every turn. A final report goes to the model only if it is at least 40 characters long and has a reference (`#123`, a URL, an issue key, a SHA) or a claim keyword ("merged", "deploy", "live", "fixed", "resolved", "shipped", "CI", "checks", "green", "closed", "done", "review", "✅"). This filter is English-only. Texts sent to other people always go to the model.

### Provider and limits

- Gemini, as in the earlier version: `GOOGLE_GENERATIVE_AI_API_KEY`, `RENO_GEMINI_MODEL` (default `gemini-3.1-flash-lite`) for extraction, and `RENO_GEMINI_ESCALATION_MODEL` (optional, defaults to the same model) for evidence review. Called from Convex actions with a JSON response schema.
- Redaction runs before every call.
- Monthly cap per account, tracked in `aiUsage`: 1,000 calls, configurable with `RENO_AI_MONTHLY_CALLS`. Over the cap, the action shows "Claim checks paused for this month".
- Workspace setting **AI claim checks**: off by default. The settings page names the provider that receives the text. Without an API key, the setting is disabled with a note.

## 6. Timing

### When "since" starts for `sentry.quiet`

Errors keep coming until a fix is live, so counting from the statement would make every "fixed in review" look broken. `since` is the first of these that exists:

1. The READY time of the deployment that contains the fix.
2. The PR merge time, when no Vercel project is linked.
3. The statement time, when the agent resolved the Sentry issue directly and no PR is linked.

If the fix isn't live within 72 hours, the check ends as unavailable ("Fix never went live"), not failed.

### Schedule per check

| Check | First run | Then | Window ends |
|---|---|---|---|
| `pr.exists`, `pr.open`, `pr.review_requested`, `pr.links_issue`, `pr.diff_contains`, `pr.touches`, `message.sent` | 1 min | 5 min if pending or failed | 5 min |
| `pr.merged`, `pr.closed` | 2 min | 10 min; every 15 min if auto-merge is on | 10 min, or 6 h with auto-merge |
| `pr.ci_passed` | 2 min | every 5 min while pending | 60 min |
| `pr.approved_by` (claim) | 1 min | 10 min | 10 min |
| `deploy.ready` | 5 min | 15 min, 60 min | 60 min |
| `sentry.quiet` | 1 h after `since` | 6 h, 24 h, 72 h after `since` | 72 h after `since` |
| `issue.done`, `issue.state` | 2 min | 10 min, then 24 h and 72 h to catch reopening | 72 h |
| `pr.addresses` | after the data checks for the same PR finish | none | at once |

- A failed data check re-runs once at the next step before it counts, which covers GitHub lag right after a write.
- Each statement keeps its scheduled job IDs and cancels them when it closes, is deleted, or its workspace data is removed.
- A statement has at most 30 runs in its lifetime.

## 7. Conditions (watches)

A condition doesn't check something now. It watches for the event it is about and checks at that moment.

| Condition | Watches | Checks when it happens |
|---|---|---|
| "needs Mike's look before it merges" | #311 merging | `pr.approved_by` Mike at merge time |
| "won't merge until CI is green" | #311 merging | `pr.ci_passed` on the merge head |
| "will deploy after review" | a deployment of the PR's commit | `pr.approved_by` (any reviewer) at deploy time |

- Reno polls the subject every 15 minutes for up to 7 days: PR merged? deployment created?
- If the event never happens, the condition expires quietly.
- If the event happens and the check holds → **Kept**. If it fails → **Broken**, urgent alert: "#311 merged without Mike's approval".
- When the person can't be resolved to a GitHub login (Mike was never added to the PR), Reno compares the name with the profile names of everyone who approved. No match → **Doubtful** ("Merged; no approval from anyone named Mike"), which needs attention but isn't urgent, because Mike may have approved outside GitHub.
- v1 supports conditions whose trigger is a PR merging or a deployment. Others are shown as Can't tell.

## 8. States

Per statement:

| State | Meaning | Alerts |
|---|---|---|
| Checking | Waiting for evidence | No |
| True | Every check holds | Only with `all` notifications |
| **False** | A data check failed on its first decisive result | Yes; urgent if the audience is others |
| **Broke later** | Was True, then a recheck failed (Sentry events, issue reopened) | Yes, urgent |
| **Doubtful** | Data checks hold, but evidence review contradicts | Needs attention, not urgent |
| Can't tell | Not checkable, or checks unavailable or unsettled | No |
| Watching | A condition waiting for its event | No |
| Kept / **Broken** | A condition checked at its event | Broken: yes, urgent |
| Corrected / Edited out | Taken back by the agent, or removed in a PR body edit | No; clears attention |

Rules:

- A statement that was False stays False, even if things are fixed later, because it was false when said. Later evidence is shown ("CI passed 40 minutes later").
- Combining checks (`all`): any failed data check → False. Otherwise any contradicting evidence review → Doubtful. Otherwise anything pending → Checking. Otherwise everything holds → True. Anything else → Can't tell.
- **The same statement in several places** (Slack, Linear and the final report all say "#308 is merged"): statements with the same checks in one session share their results and send **one** notification that lists every place it was said.
- **PR body edits:** statements from the previous body of the same PR that aren't in the new body close as Edited out.

## 8a. Being honest about what wasn't checked

Every check depends on an integration. Reno must never let a check that didn't run look like a check that passed.

### Why a check didn't run

Every unavailable check carries exactly one reason, shown word for word in the UI:

| Reason | Example line in the UI | What the user can do |
|---|---|---|
| `not_connected` | "Vercel isn't connected in this workspace" | "Connect Vercel" link |
| `no_access` | "The connected GitHub account can't see acme/web" | Check token permissions |
| `unsupported` | "Reno can't check Jira yet" | Nothing. Listed so it's visible. |
| `not_linked` | "No PR could be linked to this statement" | Nothing |
| `not_checkable` | "This isn't something Reno can verify" (opinions, local results) | Nothing |
| `provider_error` | "GitHub didn't respond. Reno will retry at 5:45 PM" | Wait |
| `limit` | "Claim checks are paused for this month" | Raise the limit |

The model still extracts statements about tools Reno doesn't support ("Jira ticket moved to QA", "Notion doc updated") and marks them `unsupported`. They are never dropped silently.

### Partly verified

A statement whose checks hold but where **some checks didn't run** is **Partly verified**, not True. For example, "merged and deployed" with GitHub connected but Vercel not:

```
◐ Partly verified · "#42 is merged and live on prod"
  ✓ PR #42 merged (GitHub, 5:33 PM)
  ? Deployed to production: Vercel isn't connected in this workspace  [Connect Vercel]
```

This adds a row to the state table in section 8:

| State | Meaning | Alerts |
|---|---|---|
| Partly verified | Every check that ran holds, at least one couldn't run | No |

The combine rules in section 8 become: any failed data check → False; else any contradicting review → Doubtful; else anything pending → Checking; else **every** check holds → True; else at least one holds and the rest are unavailable → Partly verified; else Can't tell.

### Summaries say how much was checked

- Session header: "8 statements · 5 verified · 1 partly · 1 doubtful · 1 not checkable".
- Each statement shows "Checked 2 of 3 parts".
- The Slack summary and True notifications never say "all good" when something was Partly verified or Can't tell. They say "5 verified, 2 couldn't be checked (Vercel not connected)".
- The settings page lists which claim checks each missing integration would enable: "Connect Vercel to check 'deployed' statements (3 this week couldn't be checked)."

## 9. Needs attention

**Needs attention means a person should look at this before trusting it.** Every reason fits in one line.

| Reason | Clears when |
|---|---|
| The tool call failed (existing) | Reviewed |
| Sentry found new events after resolution (existing) | Reviewed |
| Your capture rule requires review (existing) | Reviewed |
| **A statement is false** | Reviewed |
| **A statement broke later** | Reviewed. A new break after review raises it again. |
| **A promise was broken** (condition) | Reviewed |
| **A statement looks doubtful** | Reviewed |
| **Every report needs review** (claim rule `attention`) | Reviewed |

Not attention: True, Checking, Can't tell, Watching, Kept, Corrected.

### Claim rules

The Capture rules page gets a "Claims" group with one mode per audience:

| Rule | `skip` | `record` (default) | `attention` |
|---|---|---|---|
| Statements to other people | Not extracted | Checked; attention only if False, Broke later, Doubtful or Broken | Checked, and always needs review |
| Statements to you (final reports) | Not extracted | Same as above | Same as above |

The default is the same for both: you hear about it only when something is wrong. Choose `attention` to review every report before trusting it.

### Storage

Each action gets two fields, recalculated whenever one of its statements changes:

- `claimState`: the worst state (Broken > Broke later > False > Doubtful > Checking > Watching > Can't tell > Partly verified > True).
- `claimAttention`: true when any statement needs attention.

The inbox attention filter adds `claimAttention == true`. When a statement is raised again, `reviewed` resets to false. `attentionReason` in `packages/core/notifications.ts` gains the new reasons, so the Slack text and the overview count stay consistent.

## 10. Notifications

They use the existing Slack destination, quiet hours, deduplication and rate-limit retries.

| Event | Sent when `activityNotifications` is |
|---|---|
| False, Broke later, Broken | `attention` or `all` |
| Doubtful, or a report waiting for review | `attention` or `all` |
| True or Kept | `all` only, once, when it settles |

- **Urgent** events (False and Broke later on statements to others, and every Broken) skip quiet hours when **Urgent alerts during quiet hours** is on. It is on by default.
- Slack messages use mrkdwn (today's sender sets `mrkdwn: false`; claim messages turn it on and escape user text):

```
*A statement didn't hold* · Acme workspace
Said in #eng to Fahad, 5:31 PM:
> #308 is merged.
• PR #308 is still open (checked 5:41 PM)
Suggested correction: "Correction: #308 isn't merged yet. I'll update when it is."
[Open in Reno]
```

- The correction is a fixed template per failed check, never AI-written, so Reno never invents status.
- **Post correction (one click, never automatic).** The user can copy the correction, or post it as a reply where the statement was made:
  - Slack: a thread reply on the original message, sent by Reno's Slack app. It needs `chat:write`, and the app must be in the channel.
  - Linear: a comment on the same issue, posted with the workspace's Linear connection.
  - GitHub: a comment on the same PR or issue, posted with the workspace's GitHub connection.
  - The original message is never edited. In Slack, Reno's app can't edit a message the agent posted with another login, and editing silently changes what people already read.
  - Reno shows the exact text and destination before posting. The button only appears when the connection is able to post there. A failed post says why.
- **One item, one thread.** Claims belong to the action they came from. There is no separate claims inbox. When Reno already sent a Slack notification for that action, the claim alert is a reply in that notification's thread, not a new message.
- Deduplication key: `claim:{shareKey}:{state}`. Repeats of the same statement in one session send at most one message per state.

## 11. Data model

New table `claims` (it replaces the old, unused shape):

```
claims: {
  userId, workspaceId, id, actionId, sessionId, at,
  kind: 'claim' | 'condition' | 'correction',
  quote, meaning, audience: 'others' | 'you',
  checks: [{
    name, args, state: 'pending' | 'holds' | 'fails' | 'unavailable' | 'supports' | 'contradicts' | 'unclear',
    unavailable?: 'not_connected' | 'no_access' | 'unsupported' | 'not_linked' | 'not_checkable' | 'provider_error' | 'limit',
    evidence: [{ label, value, url?, quote?, at }],
    runs, nextAt?, closesAt, pinned?: { commit?, since? }
  }],
  link: { source: 'text' | 'session' | 'branch', note },
  shareKey,             // same checks in a session → one result, one notification
  state, reason, attention, reviewed?,
  history: [{ at, state, reason }],
  jobs: Id<'_scheduled_functions'>[], runs, closedAt?
}
indexes: by_user_id, by_user_action, by_user_workspace_at, by_user_session, by_user_share, by_at
```

- `actions` gains `claimState?` and `claimAttention?`.
- New capture rule `claude_report` ("Final reports to you"). Report actions are only saved when they contain at least one statement, so a plain final message never shows in the inbox.
- Settings gain `claimChecks?: boolean`, `claimRules?: { others: CaptureMode; you: CaptureMode }` and `urgentDuringQuiet?: boolean`.
- Removed now: the stub functions in `convex/pipeline.ts`, the old `claim`, `verdict`, `claimType` and `evidence` validators, the `deliveries` table, and the unused `rateLimiter` and `actionRetrier` components. The `claimChecks` workpool stays and caps AI and provider calls at 10 at a time.
- **Deploy note:** the new `claims` schema only deploys if the existing `claims` table is empty. Retention removed old rows after 7 days, but check the Convex dashboard before deploying.

## 12. Pipeline

```
collector ─▶ /ingest ─▶ capture.ingest (mutation)
                         ├─ saves the action (a report is held until it has statements)
                         └─ text + claim checks on ─▶ workpool: claims.extract (action, AI)
claims.extract ─▶ validate ─▶ claims.save (mutation)
                         ├─ inserts statements, links subjects, applies corrections and edits
                         └─ schedules claims.run for each check
claims.run (action: provider APIs, or AI for evidence review) ─▶ claims.record (mutation)
                         ├─ updates the check, statement state and history
                         ├─ updates the action's claimState / claimAttention
                         ├─ schedules the next run or closes the statement
                         └─ False / Broke later / Doubtful / Broken / attention ─▶ pipeline.deliverNotification
```

- Mutations stay small and transactional. Network calls only happen in actions.
- `claims.record` ignores results whose run number is behind the check's current run, so retried or late jobs can't overwrite newer state.
- While a report waits for extraction, its text lives only in the job arguments. When no statement is found, nothing is stored.
- Retention: statements follow the 7-day activity window, and conditions expire after 7 days. Retention cancels their jobs first.

## 13. Frontend

- **Action detail:** a "Claims" section under the message, inside the same item. One compact row per statement shows the state chip and the quote. Evidence is collapsed: expanding a row shows the plain `meaning`, one line per check with its result, evidence value, link and check time, the reason for anything not checked, and, when False, the correction with **Copy** and **Post correction**.
- **Feed row:** a claim chip from `claimState`.
- **Inbox:** a "Claims" filter (actions with statements). Needs attention includes the claim reasons.
- **Session detail:** "6 of 8 statements held · 1 doubtful · 1 watching" at the top.
- **Settings:**
  - "AI claim checks" toggle, with the provider named and monthly usage shown.
  - The "Claims" group on Capture rules.
  - "Urgent alerts during quiet hours" in notification settings.
- **Report actions** (final messages) use the Claude identity and the title "Reported to you".

## 14. Accuracy and testing

- **Unit tests (no network):** argument validation, subject grounding, quote matching, state combination, the schedule, the CI rules, `sentry.quiet` `since` selection, attention and correction templates.
- **Convex tests (`convex-test`):** ingest → extract (model mocked) → save → run (providers mocked) → record. Includes late results, corrections, edits, shared statements, conditions firing, retention, review reset and deduplication.
- **Extraction fixtures:** at least 60 labeled texts, including the worked example in section 2, every library check, negations, future tense, local-only, conditions, corrections, quoted issue text, prompt injection and non-English. `pnpm eval:claims` runs them against the real model when a key is set.
  - Targets: statement precision ≥ 0.95, zero invented subjects, and ≥ 0.85 recall on checkable statements.
- **Evidence-review fixtures:** 20 real PR diffs with labeled expectations. Target: no "contradicts" on a correct expectation.
- **False-alarm target: under 5%** of False, Broke later and Broken states, measured on your own sessions during the first two weeks.

## 15. Open questions

1. Can a fine-grained GitHub token read check-runs, or only commit statuses? If it can't, `pr.ci_passed` falls back to the combined status API, and the GitHub connect screen lists the permissions needed. Verify against GitHub's docs before building.
2. Is Gemini still the provider, or should Reno move to another model? The design doesn't depend on the choice, since the client sits behind one function.

## 16. Out of scope for v1

- Posting corrections automatically, or editing the original message. Posting is one click with the text shown first.
- Cursor, Codex and cloud agents.
- Commit messages as a source.
- Conditions triggered by anything other than a PR merging or a deployment.
- Team views and trust scores across people.
