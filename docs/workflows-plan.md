# Workflows and templates

**Status: version 1 is built**, with testing a workflow, "Only once per…", message headlines, the Automate pages and
[building with AI](workflows-ai-builder.md). Webhooks, AI steps, more integrations and paid-plan limits come later.

## Order of work

1. **Workflows and templates**, with today's integrations: Slack, GitHub, Linear, Sentry, and email through Resend. *(Done.)*
2. **More integrations** afterwards. Each one adds evidence, actions and events that workflows pick up, with a node type
   in `packages/core/workflows/nodes.ts` and an editor entry, and no change to the engine.

## No separate Checks feature

The reference design (`agent-review-final.html`) has a Checks page: a list of rules that decide what gets flagged.
Reno doesn't need it as a separate feature, because **a custom check is a workflow that ends with "Mark item: Needs
attention"**:

- "A branch deleted with unmerged commits": trigger *Agent action captured* (branch delete) → *Check branch* → *Mark item*.
- "A deployed claim without a production deploy": the same shape once a deploy evidence step exists.

What decides "needs attention" today stays as it is:

| Today | Example | Where it lives |
| --- | --- | --- |
| Built-in rules | A Slack, GitHub or Linear write failed; a claim is false; a Sentry error came back | `flagReasons` in `packages/core/notifications.ts` |
| Capture rules | Force push → record it and mark it Needs attention | Settings → Capture and claims |
| The claim engine | The agent said PR #310 is merged, but it isn't → Not true | `convex/claims/`, system-owned so "no false alarms" holds |
| Workflows | "Workflow: Force push alert" | The *Mark item* step |

**Why an item was flagged is shown on the card**: "Flagged by: false claim", "Capture rule: Branch force-pushed",
"Workflow: Force push alert". A workflow's flag is stored on the action (`actions.workflowFlag`); the others come from
fields that were already there.

## Engine

[`@convex-dev/workflow`](https://www.npmjs.com/package/@convex-dev/workflow) 0.5 (no 1.0 yet; 0.5 has the same API as
0.4 and keeps a step's `ConvexError` when it is caught). It is built on Workpool and gives durable steps, sleeps that use
no resources and survive restarts and deploys, cancel, and step history.

User-built workflows run through **one generic workflow** (`convex/workflows/engine.ts`, the only module that touches the
component). Each run stores a copy of the definition it started with; the engine replays steps exactly, so editing a
workflow while a run waits never changes that run. `convex/workflows/lib/runner.ts` decides the path: the steps
reachable from the trigger, each at most once, following the outputs each step took. A step's turn comes when every
step before it has finished; where branches meet, the step runs once if any branch reached it (n8n's Merge waits for
both inputs and blocks after an If; this doesn't).

A step that can't finish yet (a Wait, quiet hours, a cancel window, CI still running, a re-check in progress) is set
aside until its time while the other branches carry on, so one slow branch never holds up another (Zapier's Paths run
one at a time, so a Delay on one path holds back the rest). Time is the sleeps the run asked for and ties go top to
bottom, so a replay after a restart makes exactly the same calls. Two workflows never make the same change to one item
at once: the second waits for the first, then finds it done.

## Building blocks (version 1)

All of them are declared once, with their zod settings, in `packages/core/workflows/nodes.ts`, and shown in the editor
from one registry in `apps/web/src/features/workflows/nodes/`.

### Triggers

| Trigger | Runs when |
| --- | --- |
| Agent action captured | Claude Code or Cursor does something Reno records. Filters: apps, kinds of action (the capture rule categories), agents. |
| A write failed | An agent's call returned an error. Filter: apps. |
| Claim isn't true | The claim engine confirms a claim is false (confirmed by its second run). Optionally also when one stops holding. |
| Claim stopped holding | A claim Reno verified later breaks (`broke_later`). |
| Claim couldn't be checked | A claim settles as partly true or can't tell. |
| Sentry error came back | A Sentry issue the agent resolved gets new events. |
| Session ended | An agent session finishes (10 seconds later, so its last actions are in). |
| Schedule | Every day, weekdays, or once a week, at a time in a time zone. |

### Logic

**If** (Yes / No), **Filter** (continue or end the branch), **Wait** (a minute to 7 days; Reno keeps activity for 7
days), **Ask me first** (waits for you to approve or decline in Reno, for 1 hour to 7 days; continues on Approved,
Declined or No answer), **Only once per…** (continues on First time once per period, then on Again, per workflow,
repository, app or item, for a minute to 7 days; Zapier and n8n need a storage step for this), and **Stop** (ends its
branch on purpose, or the whole run, including steps still waiting on other branches, with a reason in the run
history). The picker shows them as "Flow". "Only once per…" keeps the time it last let a run through in
`workflowMarks`; a test run reads it but never writes it.

"Ask me first" is Reno's human-in-the-loop step, like Zapier's Human in the Loop, n8n's "send and wait" and the
approval steps in Activepieces and Windmill: there is always a time limit and a no-answer path. You answer on the
item's card, on the Workflows page or in the run; the question doesn't send itself, so templates put a Slack message
before it. Reno waits on an engine event (your answer, or "expired" sent at the deadline), so it continues the moment
you answer.
Conditions are plain rules, all or any (like n8n's If): app, kind of action, tool call result, agent, repository,
GitHub organization, the branch a push went to (`release/*` patterns), Slack channel, direct message, people @mentioned
in Slack, words in what the agent wrote, claim result, the check that failed, needs attention, reviewed, quiet hours.
The repository is the item's, or the one its claim is about (a Slack message saying "acme/web#42 is merged" is about
acme/web); the organization comes from the same repositories. Slack channels and people are picked from Slack and
matched by ID, so renaming a channel doesn't break a rule; a capture without the channel's ID falls back to its name.
Words match whole words or phrases, ignoring capitals: "refund" matches "Refund!" but not "refunded". A rule about
something the event doesn't carry never matches, in either direction.

### Evidence

Each continues on what it found, or on **Can't tell** when Reno can't be sure. Nothing is treated as failed without
evidence.

| Step | Outputs |
| --- | --- |
| Check CI | Passed, Failed, Can't tell. Optionally waits up to an hour for running checks. |
| Check pull request | Open, Merged, Closed, Can't tell. |
| Check branch | The session's branch: All merged, Unmerged, Can't tell (a deleted or unpushed branch can't be compared). Works after any trigger with a session, including Session ended. |
| Count Sentry events | More / Fewer than a threshold, Can't tell. |

### Actions

| Step | Does | Wraps |
| --- | --- | --- |
| Send a Slack message | DM or channel, or a reply in the item's thread; waits out quiet hours unless set to send right away | `notifications/` |
| Send an email | To the account's own address, through Resend: the workspace's Email connection, else the server's sender | `integrations/providers/resend.ts` |
| Mark item | Needs attention (with the workflow as the reason) or reviewed | |
| Undo the agent's action | Delete the comment, close the pull request, trash the issue | `inbox/lib/undo.ts` (shared with Undo) |
| Post the correction | Reno's correction where the claim was made | `claims/lib/correction.ts` (shared with Post correction) |
| Check the claim again | Re-runs the checks that couldn't run; continues on Changed, Same or Still checking | `claims/lib/recheck.ts` |

Messages are written by Reno from the event (an alert, the claim with its evidence and correction, a session summary
or a digest), never by AI. The person can add a **headline** of their own with fields Reno fills in (`{repository}`,
`{title}`, `{agent}`, `{claim}`, `{result}`, `{link}` and others; `packages/core/workflows/message.ts`), and choose
**Detailed** or **Short** (the headline and a link). The editor checks each field fits the trigger and shows a preview.
Detailed messages end with what earlier steps found and did ("Reno checked: CI failed on a1b2c3d: test", "What Reno
did: Comment deleted"), so a message after a check says why it was sent.

## Safety rules

- **Destructive and public steps** (Undo, Post the correction) run only on claims the claim engine **confirmed** false,
  never on "can't tell": the editor won't turn such a workflow on with any other trigger, and the step checks again
  when it runs. Undo also skips a claim that was true when posted and broke later. They are **opt-in** (a switch on
  the step), or reached only through an **Ask me first** you approve, which confirms each change yourself. They wait a
  **cancel window** (2 to 60 minutes) with **Cancel** in the run history, the Workflows page and on the item's card
  (canceling one change leaves the rest of the run going), check everything again when the window ends (the claim, the
  item, whether you reviewed it, unless you approved it), run at most **5 an hour per workspace**, and are listed in
  the run history with a way to reverse them: reopen a closed pull request, restore a trashed Linear issue from
  Linear's trash, or copy the text of a deleted comment (GitHub and Linear don't keep deleted comments).
- A run can wait on you for several things at once (two branches in their cancel windows, a question); each shows
  separately with its own Cancel or Approve / Decline.
- **Slack messages can't be deleted by Reno.** The Undo step and the Slack step say so.
- **No loops.** Events a workflow causes start no workflows: the result of its own re-check goes back to that run only.
- **Once per event.** Each workflow runs once per event key (a claim reaching a state, an action, a session). Messages
  are sent once per workflow, step and topic, so the agent repeating one statement in several places sends one alert.
- **Rate limits.** 100 runs per workflow per hour; skipped runs are listed with the reason.
- **Marking reviewed never hides a problem** Reno or the person's own rules found.
- **Good defaults.** Templates start off, with safe settings; the person fills in the blanks, then turns them on.
- Crons, the claim engine's own checks (confirmation runs, CI re-runs, the Sentry watch) and capture rules stay as they
  are. Workflows react to their results.

## Data model

- `workflows`: workspace, name, on or off, the trigger type (for the dispatch index), the definition (JSON, checked
  with zod), a revision for safe autosave from two tabs, the template it came from, the schedule's next job, and the
  last run.
- `workflowRuns`: the workflow, the event and its key, a copy of the definition, status, the engine's workflow ID (for
  step history), what it waits on you for (`waiting`: changes in their cancel window and questions), and the changes
  the run made.
- `workflowMarks`: when an "Only once per…" step last let a run through, per workflow, step and key.
- `workflowBuilds`: the AI builder's draft and conversation for a workflow ([details](workflows-ai-builder.md#data)).
- Workspace settings: `workflowsPaused`, `workflowChangesOff`, `workflowSlack` (the default Slack destination).
- `actions.workflowFlag`: the workflow that flagged the item.
- Templates live in code (`packages/core/workflows/templates.ts`).

## Pages

Under **Automate** in the sidebar:

- **Workflows**: your workflows with their steps, on or off, problems to fix and the last run's badge, and what
  workflows are waiting on you for (approve, decline or cancel right there).
- **Runs**: every run in the workspace in one table (workflow, status badge, what happened, when, how long), newest
  first, 15 to a page, filtered by workflow, status and date (quick ranges beside a calendar). Filters live in the
  address, so a filtered view can be shared. A run opens as a timeline of its steps.
- **Templates**: every template by group.
- **Workflow settings**: pause every workflow at once (`dispatchEvent` starts nothing while paused; runs already going
  finish), switch off undo and corrections in every workflow (those steps skip and say so), the default Slack
  destination for templates and new Slack steps, quiet hours, and the fixed limits.

## The editor

A canvas built on React Flow 12 (`@xyflow/react`), drawn entirely with `@reno/ui` tokens in light and dark mode, with
one `zustand` store per open workflow. It has undo and redo for every change (a drag is one step; typing in a field
or nudging with the arrows coalesces), keyboard support (Delete, select all, Escape, arrows, copy, cut, paste,
duplicate, save), connection rules from the shared graph rules (only real outputs, nothing into the trigger, no
loops), live problems on each step, autosave with a saved indicator and a conflict check, and a guard before leaving
with unsaved changes. Every output with nothing connected ends in a short line with **+** (as in n8n): it opens the
step picker, and the new step is added already connected, level with that output (an If's "No" step goes below its
"Yes" step). **Tidy up** (Shift+Alt+T) lines the steps up left to right, branches level with their outputs, in one
undo step (`tidyLayout` in `packages/core/workflows/graph.ts`). Steps whose integration isn't connected say "Connect
GitHub to use this". Each workflow's Runs tab uses the same table as the Runs page, and can show a run on the canvas.

**Dry run** (the button under the canvas) runs the workflow on a recent action, claim or session (the ones its trigger would start for come first) and
shows what each step would do: which way If and Filter go, what the checks find (they really read GitHub and Sentry),
the exact Slack message or email, and whether Undo or a correction would go ahead. Nothing changes: nothing is sent,
marked, deleted or posted, and no run is saved. Waits are skipped, and Ask me first takes the answer you pick.
`convex/workflows/test.ts` reuses the real step code, so a test can't drift from a run; 60 tests an hour per workspace.

**Ask Reno** builds or changes the workflow from a description, as a draft you review and apply. See
[workflows-ai-builder.md](workflows-ai-builder.md).

## Migration

Each workspace switches in one transaction, so nobody gets alerts twice or misses one: its notification settings become
workflows (`notificationWorkflows` in `packages/core/workflows/migration.ts`) and the settings are cleared in the same
mutation. It happens before the workspace's first event after the upgrade, when Slack is connected or disconnected, when
the Workflows page opens, or for every workspace with `npx convex run workflows/migration:migrateAll`.

| Before | Becomes |
| --- | --- |
| Activity alerts: all | *Slack alert for every action*: Agent action captured → Send a Slack message |
| Activity alerts: needs attention | *Slack alert when an action needs attention*: … → Filter (needs attention) → Send a Slack message |
| Claim alerts (with activity alerts on) | *Slack alert when a claim isn't true*, replying in the item's thread; sent during quiet hours unless "urgent alerts" was off |
| Sentry alerts (with activity alerts on) | *Slack alert when a Sentry error comes back* |
| Session summaries | *Session summary* |
| Quiet hours | Kept as a workspace setting, on Workflow settings |

A workspace without a Slack destination sent nothing, so it gets no workflows. The old settings fields stay in the
schema only for this conversion; the old delivery code and the Notifications page are gone (the page redirects to
Workflow settings).

## Templates

Fifteen, in five groups on the Templates page (three popular ones also show on an empty Workflows page: Ping me when a
claim is false, Check CI on pull requests agents open, and Daily digest). A template earns its place by doing a job the
inbox doesn't already do, and only one template does each job: the inbox's own Remove button already asks before
deleting, and quiet hours are a setting. Each starts off with safe settings; the blanks (which repositories, opting in, where a message goes when there's no default Slack
destination) show as problems until filled. Every template is checked in
`packages/core/workflows.test.ts` (valid, nothing overlaps on the canvas, only real blanks); the ones with branches run
end to end, branch by branch, in `tests/workflows.test.ts`.

| Group | Template | Shape |
| --- | --- | --- |
| Alerts | Ping me when a claim is false | Claim isn't true, or stopped holding → Slack (evidence and suggested correction) |
| | Alert when an agent merges or closes a pull request | Pull request merged or closed → Slack |
| | Force push alert | Force push → Needs attention → Slack |
| | Heads-up when an agent posts somewhere sensitive | Slack or GitHub action → Filter: Slack channel is … or repository is … → Needs attention → Slack |
| | Guard production database changes | Data deleted or production database changed → Needs attention → Slack at once → If data deleted: email / Wait 30 minutes → Filter: not reviewed → reminder in the thread |
| | Ping me about failed writes, once an hour per app | A write failed → Only once per app per hour → First time: Slack right away |
| | Ping me when a returning error is busy | Sentry error came back → Count events in the last hour → More than 10: Slack right away |
| Checks | Check CI on pull requests agents open | Pull request opened → Check CI (waits up to an hour) → Failed: Needs attention → Slack |
| | Flag pushes straight to main | Push → Filter: it landed, on main, master or release/* → Needs attention → Slack |
| | Flag merges with failing CI | Pull request merged → Filter: it merged → Check CI (waits up to an hour) → Failed: Needs attention → Slack |
| Follow-ups | Remind me about agent pull requests still open after 2 days | Pull request opened → Filter: it opened → Wait 2 days → Check the pull request → Open: Slack reminder |
| | Check again after one day | Partly true or can't tell → Wait 1 day → Check again → Changed: Slack |
| | Remind me about false claims I haven't reviewed | Claim isn't true → Wait 4 hours → Filter: still needs attention → Slack reminder |
| | Session summary with branch status | Session ended → Check branch → (any result) → Slack summary saying whether the branch is merged |
| Auto-fix | Fix wrong claims where they were posted | Confirmed false → If Slack → Yes: post the correction in its thread / No: delete the comment → Slack |
| Digests | Daily digest | Every day 09:00 → Slack |
| | Weekly summary by email | Mondays 09:00 → email |

## Compared with n8n and Zapier

What we checked against them, and what Reno does:

- **Branches that meet.** n8n's Merge waits for every input, so after an If (one branch runs) it blocks and needs
  workarounds. Reno runs a meeting step once when any branch reaches it.
- **Slow branches.** Zapier runs Paths one at a time, so a Delay on one path holds back the others. Reno sets waiting
  steps aside and keeps the other branches going.
- **Fallbacks.** n8n's Switch added a fallback output so unmatched items aren't dropped silently. Every evidence step
  here has "Can't tell", and If has both outputs.
- **Retries and duplicates.** n8n's "retry on fail" can repeat a write. Reno never retries a write; messages are sent
  once per workflow, step and event.
- **Flood protection.** Zapier holds runs past a limit (100 by default). Reno skips runs past 100 an hour per workflow
  and lists them with the reason.
- **Waits.** Zapier delays up to a month and n8n can wait until a date; Reno waits up to 7 days, the time it keeps
  activity.

- **Ending on purpose.** n8n has "No Operation" so an unconnected output doesn't look like an oversight, and "Stop and
  Error"; Activepieces and Windmill can stop a flow early. Reno's Stop ends a branch or the whole run, with a reason.
- **Approval.** Zapier, n8n, Activepieces and Windmill all pause for a person with a timeout path; so does Ask me first.

- **Testing.** Both have "test step" on sample data. Reno's Test runs the whole workflow on a real recent event and
  changes nothing.
- **Noisy alerts.** Both need a storage step or a Digest to send once per period; Reno has "Only once per…".
- **Building from a description.** Zapier's Copilot and n8n's AI workflow builder draft a workflow from a prompt. Reno's
  builder edits a draft one checked step at a time, never switches on changes or picks Slack destinations, and the
  person applies it.

Not built yet, worth doing next: Wait until a time of day, a Switch with several outputs, an error output on steps ("if
Slack fails, email me"), and Approve / Decline buttons inside the Slack message.

## Later

- Webhooks (trigger and step), AI steps, a Switch with several outputs, an error output on steps, Wait until a time of
  day. (No Merge step is needed: branches already meet.)
- Approve / Decline from Slack (needs Slack interactivity: a signed request URL and the app's interactivity setting).
- More triggers: an Undo was done, a connection stopped working.
- Deploy evidence (Vercel) and more integrations.
- Paid-plan limits: workflows are a natural paid feature for Reno Cloud; notifications-equivalent templates may stay free.
- Team workflows, which watch and tell but never act as a person: see [Teams](teams-plan.md).
