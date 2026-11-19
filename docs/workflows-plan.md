# Workflows and templates (plan)

**Status: next up, not started.** Revisit this plan before building.

## Order of work

1. **Workflows and templates**, with today's integrations: Slack, GitHub, Linear, Sentry, and email through Resend.
2. **More integrations** afterwards. Each one adds evidence, actions and events that workflows pick up from the
   provider registry, with no workflow code to change.

## No separate Checks feature

The reference design (`agent-review-final.html`) has a Checks page: a list of rules that decide what gets flagged.
Reno doesn't need it as a separate feature, because **a custom check is a workflow that ends with "mark Needs
attention"**:

- "A deployed claim without a production deploy": trigger *claim found* → evidence step *check deploy* → *mark Needs
  attention*.
- "A branch deleted with unmerged commits": trigger *action captured* (branch delete) → evidence step *check branch* →
  *mark Needs attention*.

Building both would create two places that do the same thing. What decides "needs attention" today stays as it is:

| Today | Example | Where it lives |
| --- | --- | --- |
| Built-in rules | A Slack, GitHub or Linear write failed; a claim is false; a Sentry error came back | `attentionReason` in `packages/core/notifications.ts` |
| Capture rules | Force push → record it and mark it Needs attention | Settings → Capture rules |
| The claim engine | The agent said PR #310 is merged, but it isn't → Not true | `convex/claims/`, system-owned so "no false alarms" holds |

Two ideas from the Checks design are worth keeping:

1. **Show why an item was flagged**: "Flagged by: false claim", "Capture rule: force push" or "Workflow: Deploy check".
   Store the reason on the action and show it on the card. It is cheap and makes the inbox trustworthy.
2. **Evidence steps**: workflow steps that read a provider (check deploy, check CI, check branch, count Sentry events)
   and pass the result to a condition.

## How integrations relate to workflows

Each integration's entry in `convex/integrations/providers/registry.ts` grows to declare up to three things:

| An integration provides | Examples | Used by |
| --- | --- | --- |
| **Evidence** (read) | GitHub: PR state, CI, branches. Vercel: is this commit live. Sentry: events since a fix | Evidence steps and conditions |
| **Actions** (write) | Slack: send a DM. GitHub: comment, close a PR. Linear: comment, reopen an issue | Workflow steps |
| **Events** (optional) | Sentry: new event. GitHub: PR merged. Vercel: deploy finished | Workflow triggers, and "wait until …" |

```
Agent action ─▶ capture rules and built-in rules ─▶ Workflows (triggers, conditions, evidence, actions)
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
- mark as needing attention (with the workflow named as the reason), or as reviewed
- evidence: check CI, check a pull request or branch, count Sentry events, and later check a deploy, passing the result to
  a condition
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
- on `actions`: the reason an item was flagged (built-in rule, capture rule, or the workflow that marked it)
- `workflowRuns`: workflow, the event that started it, the definition it ran with, status, and the component's
  workflow ID for step history
- templates live in code, as definitions with blanks the person fills in

## Builder UI

Start with a list builder ("When… If… Then…"), like the automations in Linear and GitHub. A visual node canvas, in
the style of n8n, comes later and only if people ask for it.

The reference design (`agent-review-final.html`) has both: a simple automations list ("When a claim is contradicted
→ DM me in Slack, prepare a correction") and a canvas with these node types:

- **Triggers:** agent action captured, check flagged, session ended, schedule, webhook. Reno has no separate checks,
  so "check flagged" maps to its own events: a claim became false, a write failed, a Sentry error came back.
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

- Follow the [order of work](#order-of-work): workflows first, more integrations after.
- Grow the provider registry to declare evidence, actions and events, so workflows read it.
- Add the reason an item was flagged to actions, and show it on the card.
- Check `@convex-dev/workflow` for a 1.0 release and API changes.
- Decide which templates are free and which are paid.
- Decide whether workflows belong to a person or to a whole workspace once teams arrive.
