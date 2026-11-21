# Teams

**Status: plan. Nothing here is built.** Reno today is one person per workspace. This note is what changes when a lead
and their team share a workspace: what breaks in today's code, how integrations and workflows work in a team, and the
order to build it in.

## The core problem

Today one account plays five roles at once. In a team they become different people, and almost every bug below comes
from code that assumes they're the same.

| Role | Today | In a team |
| --- | --- | --- |
| Whose data it is | you | the team workspace |
| Whose agent did it | you | Sara |
| Who is looking or clicking | you | the lead |
| Whose GitHub or Slack account Reno uses | you | the team's, or Sara's own |
| Who made the workflow, and who it tells | you | the lead made it; it should tell Sara |

Every table is keyed by `(userId, workspaceId)` and access is checked with "is this my `userId`"
([`assertWorkspace`](../convex/model/auth.ts)). Letting a second person into a workspace without changing that breaks
the things listed under [What breaks today](#what-breaks-today).

## Decisions

1. **Team workflows watch and tell. They never act as a person.** No personal tokens, no deleting, editing or
   correcting anyone's messages. Changing what an agent posted is the agent owner's job, from their own inbox or their
   own workflows.
2. **Two kinds of connection:** team connections for reading and alerting, personal connections for changing things as
   that person.
3. **Two kinds of workflow:** team workflows (admins, run on everyone's agents) and my workflows (run on my agent only).
4. **Only the agent's owner can Undo or Edit their items.** The lead's tool is **Ask the person to fix**.
5. **Reports are about agents, repos and mistakes, not ranking people.** Names route messages and group digests. A
   leaderboard makes people unlink their folders.

## Integrations in a team

### Team and personal connections

| App | Team connection (an admin connects it once) | Personal connection (each member) | Why |
| --- | --- | --- | --- |
| Slack | The Reno Slack app's bot | My Slack account (user token) | A bot can't delete a message a person posted; only that person's token can |
| GitHub | The Reno GitHub App | My GitHub token (optional) | The org installs the App once and it reads every chosen repo |
| Linear | A key for checking | My Linear key | Linear keys always belong to a person; changes as Sara need Sara's key |
| Sentry, Vercel | Organization token | — | Organization-level by nature |
| Email | The team's sender (Resend) | — | Each recipient's own address |

A workspace has **exactly one Slack**. Two members connecting two Slack workspaces would split the alerts.

### Whose token Reno uses

About 30 places in the backend load a token today, each with
`integrations.by_user_workspace_provider` and whichever `userId` it has at hand: the clicker, the workflow owner or
the agent's owner. That gets replaced by **one function** with one rule:

| What Reno is doing | Token | Never |
| --- | --- | --- |
| Checking a claim, CI or Sentry; building a digest | The team connection, else the agent owner's own | Anyone else's personal token |
| Sending an alert | The team Slack bot or team email | — |
| Undo, edit or correction | Only the agent owner's own token, started by the owner | The lead's or the clicker's token |

### Who Sara is in each app

Reno needs a map from each member to their Slack user ID, GitHub login and Linear user. Today it guesses "me" from the
token: comment matching uses the token's login ([`githubComments.ts`](../convex/inbox/lib/githubComments.ts)), and
"Send to me" looks up the editor's email when they edit the workflow
([`slackDirectory.ts`](../convex/integrations/slackDirectory.ts)). The map is filled when a member connects their own
accounts, or by looking up their email with the team's Slack bot. It's used to DM "the person whose agent did it",
to find their comments, and to show "Sara via Claude Code".

### Roles

- **Owner and admins:** connect, replace and disconnect team connections; create and edit team workflows.
- **Members:** their own personal connections and workflows. They see whether team connections work, never the tokens.
- **Connection problems** (a token stopped working) show to admins, and to members whose alerts it stops.

## Team workflows

### A run from start to finish

```
Sara's Claude Code posts "CI is green on #42" on GitHub
 → collector on Sara's laptop (folder linked to workspace "Acme")
 → saved as: workspace Acme, done by Sara's agent
 → AI reads the claim (Acme's AI budget)
 → checked with Acme's GitHub App → CI failed → the claim is false
 → event "claim false" {Acme, Sara}
 → start Acme's team workflows and Sara's own workflows in Acme
 → team workflow "False claims":
      DM the person whose agent did it → Sara's Slack ID from the map, Sara's quiet hours
      Post in #eng-alerts → team bot
      Ask the person to fix → Sara opens the item in Reno and decides
 → run history: Sara sees this run, admins see every run
```

### Team workflow or my workflow

| | Team workflow | My workflow (in a team workspace) |
| --- | --- | --- |
| Who creates and edits | Owner and admins | Any member, for themselves |
| Runs on | Every member's agents | Only my agent |
| Tokens | Team connections only | My own connections |
| Steps | Triggers, conditions, waits, checks, Slack (channel, the person, admins), email, Mark item, **Ask the person to fix** | Everything, including Undo, Post correction and Edit |
| Sends to | Channels, the person whose agent did it, admins, a chosen member | Me |
| Who sees runs | Admins see all; each person sees runs about their own agent | Me |
| When a member leaves | Stays: it belongs to the team | Deleted with them |

### Rules inside team workflows

- **Recipients** are resolved when Reno sends, not when the workflow was edited: the person whose agent did it (the
  default for DMs), a chosen member, admins, or a channel. "Me" doesn't exist in a team workflow.
- **Quiet hours** belong to whoever receives the message. Channel posts ignore them.
- **Ask the person to fix** DMs them the evidence and a link to the item. They Undo or correct it with their own
  token. "Ask me first" isn't needed in team workflows, because they change nothing.
- **Digests:** a team digest covers everyone's actions, grouped by person. My digest covers only mine.
- **Safety:** a workspace Pause switch stops all of the workspace's workflows, and limits apply per workspace.
- **Templates** that change things ("Fix wrong claims where they were posted") are personal only. The editor hides
  Undo, Post correction and Edit in team workflows.

### Team template ideas

Alerts:
- **False claim:** tell the person and ask them to fix it. For production repos, also post in #eng-alerts.
- **Risky action → admins:** force push to main, a production database change, deleted data.
- **"Fixed" but the error came back:** tell the person and #eng-alerts.
- **Agent merged a pull request → #deploys**, so the team sees what agents ship.
- **An agent's writes keep failing:** usually an expired token on someone's machine. Tell that person, at most hourly.
- **Agent posted somewhere sensitive:** a customer or shared Slack channel, or another team's repo.

Follow-ups:
- **Escalation:** not fixed after a day → remind the person; after two days → tell the lead.
- **Agent's pull request has failing CI and no one touched it for a day** → remind the person.
- **Too many "can't tell" for one person:** usually a missing connection. Tell them how to connect it.

Digests:
- **Daily team digest in a channel**, grouped by person.
- **Weekly lead report by email:** false claims by repo and agent, common mistakes, what's still unfixed.
- **Monday leftovers:** items in Needs attention for over a week.

Onboarding:
- **A new member's first session → welcome DM** with what to connect.

The three to ship as default team templates: false claim → tell the person and ask them to fix it, escalating to the
lead after a day; risky actions → admins; the daily team digest.

## What breaks today

Found by reading the code. Each one breaks the moment a second person joins a workspace.

### Access and data

- **Personal workspaces would mix.** Every Personal workspace is `workspaceId: undefined`. A workspace-first query
  for `undefined` would return every user's Personal data. Each Personal workspace needs a real ID first.
- **Indexes are the permission check.** Inbox queries start with `userId` ([`items.ts`](../convex/inbox/items.ts)).
  Switching them to the workspace removes the check, so membership must be checked explicitly.
- **The lead's team view would be empty:** feeds read only the viewer's rows, and session lists drop other people's
  sessions ([`sessions.ts`](../convex/model/sessions.ts)).

### Capture

- **A removed member keeps sending data.** Ingest checks only that the folder link belongs to the machine's owner, not
  team membership ([`ingest.ts`](../convex/capture/ingest.ts)).
- **Capture rules are read per member,** so the team can't set one policy.
- **Deleting a workspace removes only the owner's rows and links** ([`account.ts`](../convex/model/account.ts)).
  Members' machines keep sending to a workspace that no longer exists.

### Inbox and claims

- **Undo, edits and corrections use the clicker's token** ([`undo.ts`](../convex/inbox/undo.ts),
  [`commentEdits.ts`](../convex/inbox/commentEdits.ts), [`review.ts`](../convex/claims/review.ts)). The lead clicks
  Remove, and GitHub records that the lead deleted Sara's comment. On Slack it fails.
- **Finding the agent's comment matches the token's GitHub login**, so with someone else's token Reno can't find it.
- **"Reviewed" is one yes/no per item,** shared by everyone.
- **Members' claims come out "can't tell"** unless they connected their own accounts: checks use only the agent
  owner's tokens ([`checking.ts`](../convex/claims/checking.ts)), never the team's GitHub App.
- **The AI quota is per person** ([`reading.ts`](../convex/claims/reading.ts)): ten members get ten times the calls on
  one key.

### Integrations

- **Workflow steps use the workflow owner's tokens** ([`data.ts`](../convex/workflows/lib/steps/data.ts),
  [`changes.ts`](../convex/workflows/lib/steps/changes.ts)).
- **The GitHub App belongs to whoever installed it** ([`githubApp.ts`](../convex/integrations/githubApp.ts)). If that
  person deletes their account, all their integrations go with it, and the team loses GitHub.
- **Only the owner can connect anything,** and the editor's "Connect Slack first" checks only the editor's own
  connections ([`workflow.ts`](../convex/workflows/lib/workflow.ts)).
- **Connection errors show only to whoever connected it.**

### Workflows

- **Team workflows never start for members.** Reno looks for workflows owned by the agent's owner
  ([`events.ts`](../convex/workflows/lib/events.ts), [`dispatch.ts`](../convex/workflows/lib/dispatch.ts)).
- **A run can't see the item:** runs carry the workflow owner's ID, and steps look the item up by it
  ([`subject.ts`](../convex/workflows/lib/subject.ts)).
- **Digests count only the owner's actions,** and session summaries are empty for members
  ([`data.ts`](../convex/workflows/lib/steps/data.ts)). Wrong numbers, no error.
- **"Send to me" is the editor's Slack ID,** frozen when the workflow is edited. Email goes only to the workflow owner.
  Quiet hours are the owner's, not the recipient's.
- **Only the workflow owner can answer "Ask me first"** ([`runs.ts`](../convex/workflows/runs.ts)).
- **Pause and "Changes off" are per person** ([`dispatch.ts`](../convex/workflows/lib/dispatch.ts),
  [`changes.ts`](../convex/workflows/lib/steps/changes.ts)), so a team switch wouldn't cover members.
- **"One change per item" and the change limit are per person** (`workspaceKey` in
  [`limits.ts`](../convex/workflows/lib/limits.ts)). Team workflows changing nothing (decision 1) removes most of this.
- **A workflow flag holds one workflow:** the last workflow to flag an item replaces the others. This is a bug today
  too, with two workflows flagging the same item.
- **Deleting a member's account deletes the team workflows they made.** There's no way to hand a workspace over.

### Already fine for teams

- Two admins editing one workflow: saving checks the revision and reports a conflict.
- Run limits are per workflow, and each workflow runs once per event.
- Actions a workflow takes never start workflows, so there are no loops.
- A Slack destination remembers its Slack workspace and fails clearly if Slack was reconnected to another one.

## Order of work

**Step 0: groundwork users can't see.** Every current test stays green.
- Each Personal workspace gets a real ID.
- A `workspaceMembers` table (`workspaceId`, `userId`, role); today's owner becomes its only member.
- Access checks become "are you a member, with which role", never "is it your `userId`".
- Every action, claim, session and run records whose agent did it, separately from the workspace.
- One token function replaces the 30 lookups, with a test for each purpose.
- The member-to-app identity map, and a team-or-personal field on each connection, with who connected it.

**Step 1: invites and a read-only team view.** Removing a member unlinks their folders at once and refuses their
machine.

**Step 2: team connections and team workflows.** Roles, recipients resolved when sending, quiet hours per recipient,
the workspace Pause switch, team digests, Ask the person to fix.

**Step 3: team rules and reports.** Capture rules for the whole team, a workspace AI budget, the weekly lead report.

### Tests that must exist

- A two-person fixture where the agent's owner, the viewer and the workflow owner are three different people, run
  against every existing scenario.
- Isolation: team A never sees team B; Personal workspaces never mix; a removed member's machine is refused.
- Tokens: a team workflow never loads a personal token; Undo never uses anyone's token but the agent owner's.
