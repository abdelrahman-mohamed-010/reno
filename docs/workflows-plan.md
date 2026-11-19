# Checks, workflows and templates (plan)

**Status: planned, not started.** Revisit this plan before building.

## Order of work

1. **More integrations.** Each adds evidence Reno can check and actions workflows can take.
2. **Checks.** Strengthen the claim system and make every rule that flags something visible and switchable.
3. **Workflows and templates.** React to what checks flag.

Workflows don't need every integration first. They need the core set (Slack, GitHub, Linear, Sentry and email) and
the Checks layer, because "a check flagged this" is their main trigger.

## Checks: what they are

**A check is a rule that decides what Reno flags.** Flagged actions land in Needs attention. Checks decide *what is
wrong*; workflows decide *what to do about it*.

Reno already checks things, but the rules are hidden in code and split across settings:

| Today | Example | Where it lives |
| --- | --- | --- |
| Built-in rules no one can see or change | A Slack, GitHub or Linear write failed → Needs attention | Hard-coded (`attentionReason` in `packages/core/notifications.ts`) |
| Capture rules | Force push → record it and mark it Needs attention | Settings → Capture rules |
| Claim checks | The agent said PR #310 is merged, but it isn't → Not true → Needs attention | AI and evidence, with one on/off switch |

The Checks page brings these into one list where each check has a name, a severity, an on/off switch and a count of
how often it fired:

| Check | Severity | Exists today |
| --- | --- | --- |
| The agent's claim is false (merged, CI, approved, …) | High | Yes |
| A write failed | High | Yes |
| Force push or history rewrite | High | Yes |
| A Sentry error came back after a fix | High | Yes |
| A "deployed" claim without a production deploy | Medium | No: needs Vercel deploy evidence |
| A branch deleted with unmerged commits | Medium | No |
| Two sessions said different things about the same pull request | High | No |
| The agent posted somewhere it never posted before | Low | No |

Why it matters:

- **Trust.** Every flagged item says which check flagged it, so nothing looks random.
- **Less noise.** People turn off the checks they don't care about.
- **Workflows.** "When the deploy check flags something, DM me" is simple. Without checks, every workflow would rebuild
  its own "is this wrong?" logic, which is noisy and goes against "no false alarms".

### How to build it

It is mostly reorganizing what exists, not a big new feature:

1. Merge Capture rules and the claim on/off switch into one **Checks** settings page.
2. Store which check flagged each action, and show it on the item.
3. Add new checks one at a time as integrations make them possible.

The reference design (`agent-review-final.html`) has this page: a list of checks with severity, switches and counts,
a filter (all, on, off, fired today) and a "New check" builder.

## How integrations relate to checks and workflows

Each integration's entry in `convex/integrations/providers/registry.ts` grows to declare up to three things:

| An integration provides | Examples | Used by |
| --- | --- | --- |
| **Evidence** (read) | GitHub: PR state, CI, branches. Vercel: is this commit live. Sentry: events since a fix | Checks, and evidence steps in workflows |
| **Actions** (write) | Slack: send a DM. GitHub: comment, close a PR. Linear: comment, reopen an issue | Workflow steps |
| **Events** (optional) | Sentry: new event. GitHub: PR merged. Vercel: deploy finished | Workflow triggers, and "wait until …" |

```
Agent action ─▶ Checks (use integrations' evidence) ─▶ flagged ─▶ Workflows (logic, AI and integrations' actions)
```

Because everything goes through the registry:

- The builder shows only what's connected. A step for an integration that isn't connected says "Connect GitHub to use
  this".
- Least privilege holds: evidence needs read access; an action asks for write access only when someone adds it.
- A new integration adds its evidence, actions and events everywhere at once.

## Workflows: goal

Let people decide what Reno does when something happens, instead of fixed settings:

- "When a claim is false, send me a Slack DM."
- "When a claim is false, email me."
- "When a GitHub comment's claim is confirmed false, delete it and ping me."
- "When a Slack message has a claim Reno can't tell, check again after one day."

Ready-made **templates** cover the common cases, so most people never build a workflow from scratch.

## What it replaces

| Today (fixed) | Becomes |
| --- | --- |
| Notification settings (Slack DM or channel, "Needs attention only" or "All") | Workflows that send Slack messages |
| Claim alerts (Not true, as a reply in the item's thread) | A template |
| Session summaries | A template |
| Quiet hours | A condition, or a setting on each delivery step |
| User-requested re-checks | A "check again" step |

The old settings and their code are removed once workspaces are migrated (see [Migration](#migration)).

## What stays as it is

- **Crons** (retention cleanup, the daily connection check) are system housekeeping, not user automation.
- **The claim engine's own checks**: the confirmation run before a claim counts as false, re-runs while CI is
  pending, and the Sentry watch. They decide what's true, and must not be user-editable without breaking "no false
  alarms". Workflows react to their results.
- **Capture rules** that mark an action as needing attention run at capture time, because the inbox needs them
  instantly. They can become workflow conditions later.

## Engine

Use Convex's official [`@convex-dev/workflow`](https://www.npmjs.com/package/@convex-dev/workflow) component (v0.5 at
the time of writing; check for 1.0 before building). It's built on Workpool, which Reno already uses, and provides:

- steps in order, with retries and backoff
- `step.sleep` for waits such as one day, using no resources while waiting
- resuming after restarts and deploys
- cancel, restart from a step, status and step history (for a run history UI)
- `awaitEvent`, for "wait until the pull request merges"
- limits on how many steps run at once

It runs workflows written in code. User-built workflows run through **one generic workflow** that reads the saved
definition (JSON) and runs its steps in turn. Each run stores a copy of the definition it started with: the
component replays steps exactly, so editing a workflow while a run is waiting must not change that run.

Keep Reno's code that touches the component in one module, so an upgrade before 1.0 stays small.

Reno builds the rest: triggers, the step library, templates, the builder UI and the safety rules.

## Building blocks

### Triggers (events Reno already detects)

- an action was captured
- a claim became Not true, partly true or can't tell
- a claim stopped holding (`broke_later`)
- a Sentry issue had new events after a fix
- a session ended
- an Undo was done
- a connection stopped working
- a schedule (daily or weekly)

### Conditions

- app (Slack, GitHub, Linear, …) and action type
- claim state, and which check failed (merged, CI, approved, …)
- agent (Claude Code, Cursor)
- repository, workspace or session
- needs attention
- time (inside or outside quiet hours)

### Steps

- send a Slack message (DM, channel, or reply in the item's thread)
- send an email (Resend is already used for sign-in emails)
- mark as needing attention, or as reviewed
- Undo: delete the comment, close the pull request, trash the issue
- post the correction
- check the claim again
- wait (minutes to days)
- call a webhook (later)

Most steps wrap code that already exists: notification delivery (`convex/notifications/`), Undo
(`convex/inbox/undo.ts`), corrections and re-checks (`convex/claims/review.ts`).

## Safety rules

These matter more than the engine.

- **Destructive steps** (delete, close) run only on confirmed claims, never on "can't tell", and only when the person
  opts in. They wait a short time with a **Cancel** button, appear in the run history with Undo, and are limited in
  how often they can fire.
- **Slack messages can't be deleted by Reno**: Slack only lets the sender delete them, and the agent sent them as
  the person. The builder must say so; delete applies to GitHub and Linear.
- **No loops**: actions a workflow takes never trigger workflows.
- **Once per event**: each step runs once per event, using the once-per-key rule notifications already use.
- **Dry run**: show what a workflow would have done on recent activity before turning it on.
- **Good defaults**: templates set the safe options, so the easy path keeps Reno's "no false alarms" promise.

## Data model

- `workflows`: workspace, name, trigger, conditions, steps, enabled, created from which template
- `workflowRuns`: workflow, the event that started it, the definition it ran with, status, and the component's
  workflow ID for step history
- templates live in code, as definitions with blanks the person fills in

## Builder UI

Start with a list builder ("When… If… Then…"), like the automations in Linear and GitHub. A visual node canvas, in
the style of n8n, comes later and only if people ask for it.

The reference design (`agent-review-final.html`) has both: a simple automations list ("When a claim is contradicted
→ DM me in Slack, prepare a correction") and a canvas with these node types:

- **Triggers:** agent action captured, check flagged, session ended, schedule, webhook
- **Logic:** if, switch, filter, wait, merge
- **Evidence:** check deploy, check CI, check Sentry, check branch
- **AI:** extract claims, draft a correction, classify
- **Actions:** Slack, Linear, GitHub, PagerDuty, Sentry, add to Needs attention

## Migration

Switch each workspace in one step, so nobody gets alerts twice:

1. Convert the workspace's notification settings into equivalent workflows from templates.
2. Turn the old notification path off for that workspace, in the same mutation.
3. Once every workspace has switched, remove the old settings and their code.

## Templates

Ship first: **1, 2, 4, 9, 13, 17 and 18**. They cover today's features, Reno's core promise and the auto-fix case.

### Alerts

1. **Ping me when a claim is false**: Slack DM with the evidence and the suggested correction.
2. **Alert in the item's thread**: reply under the item's earlier Slack alert when its claim fails (today's
   behavior).
3. **Email me about false claims**: the same as 1, by email.
4. **Force push alert**: when an agent force-pushes or rewrites history.
5. **Failed tool calls**: when an agent's Slack, GitHub or Linear call fails.
6. **Error came back**: when a Sentry issue the agent fixed gets new events.
7. **Claim stopped holding**: when something that was true later broke (a revert, CI turned red).
8. **Broken connection**: when a GitHub, Slack or Linear token stops working.

### Auto-fix (with a cancel window)

9. **Delete wrong comments and tell me**: for a GitHub or Linear comment whose claim is confirmed false, wait
   10 minutes with Cancel, delete it, then send a DM saying what was removed. Opt-in only.
10. **Post the correction automatically**: reply with Reno's correction in the same thread or pull request.
11. **Close accidental pull requests**: close a pull request an agent opened in a repository marked as protected,
    and say so.
12. **Hold comments during quiet hours**: mark agent comments posted during quiet hours for review.

### Follow-ups

13. **Check again after one day**: for "can't tell" and "partly true" claims; notify only if the result changed.
14. **Check again when CI finishes**: for "CI is green" claims made while CI was still running.
15. **Watch a fix for a week**: keep watching Sentry for 7 days after a "fixed" claim.
16. **Review reminder**: if the agent said a pull request is up for review and nobody is requested after 2 hours,
    remind the person.

### Digests

17. **Daily digest**: one Slack or email message each morning: what agents did, what needs attention, false claims.
18. **Session summary**: when a session ends (today's feature).
19. **Weekly trust report**: claims that were true, false or unchecked, per agent and per app.

### Review

20. **Mark the safe stuff reviewed**: verified actions in low-risk categories, such as pushes to your own branch,
    so the inbox shows only what matters.

## Phases and estimate

1. **Version 1 (about 1 to 1.5 weeks with the component):** the engine, 6 to 8 triggers, about 6 steps (Slack,
   email, mark, Undo, check again, wait), the first 7 templates, the list builder, migration of today's settings,
   and run history.
2. **Later:** webhooks, more triggers and steps, the rest of the templates, then a visual canvas if people ask for it.

Workflows are a natural paid feature for Reno Cloud: notifications stay free; workflows are part of the paid plan.

## Before starting

- Follow the [order of work](#order-of-work): integrations, then Checks, then workflows.
- Grow the provider registry to declare evidence, actions and events, so checks and workflows read it.
- Check `@convex-dev/workflow` for a 1.0 release and API changes.
- Decide which templates are free and which are paid.
- Decide whether workflows belong to a person or to a whole workspace once teams arrive.
