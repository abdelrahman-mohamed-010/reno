# Core engine plan

How Reno should treat what agents do in your name: a record that never forgets, a short list of what still needs you, and actions that look before they act. Every claim about today's code was checked against `main`, with functions named so they can be found when line numbers move.

## The idea

Every captured item has three layers:

| Layer | Question | Changes? |
|---|---|---|
| **Record** | What did the agent do, where, when, and what did it say? | Never. Later changes are added next to it, never written over it. |
| **As said** | Was each claim true when the agent sent the message? | Decided once, then fixed. |
| **Now** | Is the message still there, as written? Is the claim true now? | Live. Looked at again over time. |

From that, four rules:

1. **Needs attention is about now.** An item leaves on its own when its problem is gone, with a visible reason. The record and the "as said" verdict stay.
2. **Only proof changes anything.** "Not found" or "can't see" is never "deleted" or "resolved". When Reno can't tell, it says so and changes nothing.
3. **Every action looks before it acts:** Undo, Edit, Post correction, and the workflow Undo and correction steps.
4. **Claims stay narrow and neutral.** Only claims about state are checked, judged as of when they were said, and worded as matching or not matching the provider, not as lies.

## How the engine works today

These are the facts the plan builds on.

**Capture and later changes by the agent**
- **Agent edits:** an edit the agent makes to a message Reno captured is merged into the original item. `mergeCapturedMessage` in `convex/capture/lib/messageEdits.ts` sets `agentEdit`. If the text changed, it archives the old statements and reads the claims again (`archiveClaims`, `queueClaims`).
- **Agent deletes are not merged.** `messageOperation` returns only `post` and `edit`, so a delete becomes a separate "Deleted a comment" item. The original keeps its claims and its place in Needs attention. Delete items do carry `refs.commentId` (GitHub `delete_issue_comment`, Linear `delete_comment`), so they can be linked.
- **Edits and deletes outside the agent are never seen:** by you on the website, by teammates, or by moderators. Reno reads a provider only when you press Load or Edit, or when it fills in missing text.

**Needs attention**
- It is computed from fields on the action:
  - `inbox.items.list` filters on: not `reviewed`, not `snoozed`, and one of `result === 'error'`, `sentryOutcome.events > 0`, `reviewRequested`, `claimAttention` or `workflowFlag`.
  - `flagReasons` in `packages/core/notifications.ts` gives the label.
- For claims, the stored flag is `claimAttention`. `refreshAction` in `convex/claims/lib/queue.ts` sets it when any current statement is `false` or `broke_later`, or when the claim rule says "review every claim".
- A new alarm reopens an item you reviewed or snoozed (`claims.checking.record`).

**Claims**
- **Reading:** the AI reads the message (`claims.reading.extract`), and the statements are saved with `at = agentEdit.at ?? item.at`. That time comes from the collector's clock. A busy AI is retried for about 24 hours (`retryDelays`).
- **First check:** at `max(statementAt + offset, now)` (`firstRunAt`). If the AI was slow, every check runs late, against the current state.
- **A failure** needs a second, confirming run before it counts (`applyResult`, `strike`).
- **"False" is sticky:** once a statement is `false` or `broke_later`, `combine` keeps it forever.
- **"Became true later" is recorded but changes nothing:**
  - After a confirmed failure, the check types in `watchedLater` are looked at again at +1 h, +6 h and +24 h (`laterOffsets`): merged, CI, approved, review requested, issue done, issue state, open. Checks whose subject Reno guessed (`linkedBy`) are not watched.
  - If one holds, `later.heldAt` is set and the item shows "Became true later".
  - The statement stays `false` and keeps `claimAttention`, so the item stays in Needs attention. A correction is still offered, and a workflow can still post one.
- **Workflows hear about a claim** only when its state changes and settles (`queueWorkflowEvent` in `record` and `save`). "Became true later" isn't a state change, so no workflow hears it.
- **Corrections:**
  - The text is fixed by Reno, never written by the AI (`correction()`). Some versions promise things in the person's name: "I'll update you when it is", "I'm looking into it".
  - Posting from the inbox takes one click, with no confirm (`claims-section.tsx` → `claims.review.postCorrection`).
  - The server checks only that the stored state is an alarm and that no correction was posted. It never looks at GitHub or Linear first.

**Undo, Edit and workflow changes**
- **Undo looks first only for pull requests.** It GETs the PR first and refuses a merged one. For comments it DELETEs straight away, and a 404 becomes "It was already deleted" (`runUndo`, `convex/inbox/lib/undo.ts:70`). GitHub also answers 404 when the token can't see the repo.
- **Linear is the same:** a comment not found by its hash, or an issue not found, becomes "already deleted".
- **Slack is fine:** only `message_not_found` counts as deleted.
- **After Undo,** `undone` and `reviewed: true` are set, with no record of who did it.
- **Edit already does it right:** it reads the current text, compares a version, and refuses if the comment changed since you opened it (`inbox.commentEdits.save`). Undo and corrections should follow the same pattern.
- **Workflow Undo and correction steps** check again at the end of the cancel window (`readyToChange` in `convex/workflows/lib/steps/changes.ts`). But only Reno's stored state: the claim is still false, not reviewed, not undone. Never the provider. Since "false" is sticky, a correction can be posted after the PR merged.

**Alerts**
- Workflow messages remember their Slack thread per item and destination (`saveDelivery`, `threadFor` in `convex/notifications/delivery.ts`). A follow-up can reply in the same thread.

**Slack reading**
- Reno reads Slack messages only with the person's own Slack token and its history scopes (`slackAccount.ts`, `conversations.replies`). The bot never reads messages. Without that token, Reno can't see whether a Slack message still exists.

**The record can lose or mislabel things**
- **Long messages are dropped:** the collector keeps up to 20,000 characters (`contentLimit`), `/ingest` refuses bodies over 16,000 characters with 413 (`convex/http.ts`), and the collector deletes the event on 413 (`packages/cli/cli.ts`).
- **Successful pushes are marked failed:** in a compound shell command, every write inherits the whole call's exit code (`normalizeAll` in `packages/cli/hooks.ts`), and on failure the push output is in `error`, which isn't parsed.
- **New Linear issue keys are lost:** the key is only in the URL, which `hooks.ts` doesn't read for creates.

## The problems, in one list

1. **A false claim never stops being a problem,** even after it became true. The item stays in Needs attention, a correction is still offered, and a workflow can still post one.
2. **Claims are judged against the state at check time, not send time.** If the AI is slow, every check is late, which caused the false alarms in the review: a branch check that counted the PR's own merge commit, and a Linear "Staged" issue. Also, about a quarter of "Verified" results rest only on `pr.exists`.
3. **The record doesn't follow what happens next.** Agent deletes aren't linked to the original. Outside edits and deletes are never seen.
4. **Actions don't look before acting:** comment Undo, Post correction, and the workflow Undo and correction steps.
5. **Undo can report a delete that didn't happen** (404 or not found that really means "can't see").
6. **Claims are wider and harsher than they need to be.** Most extracted statements can't be checked, the wording reads as an accusation, and corrections promise things in the person's name.
7. **Records are lost or mislabeled** (long messages, compound pushes, Linear keys).
8. **Silent limits.** When Undo, Edit or Post correction isn't possible, the button just isn't there, with no reason.

## The plan

Eight steps, in order. Steps 1–5 are the core and are small. Steps 6–8 follow.

### Step 1. Never lose or mislabel the record (S)

- **Long messages:**
  - Raise the `/ingest` cap to a named constant (64,000 characters) next to `contentLimit`.
  - On 413, the collector shortens `content` and then `error`, ending with "… [shortened by Reno: the full text was N characters]", and retries. As a last try it sends the record without text.
  - It deletes the event only if that last try also fails.
- **Compound pushes:**
  - Parse push output from both `tool_response` and `error`.
  - A push whose ref updated (a `->` line, not `! [`) is `ok` whatever the exit code; a rejected one is `error`, titled "Tried to push to GitHub".
  - Other writes in the same command keep the call's result.
- **Linear keys:** read the key from the captured URL, both in the collector and as an `undoPlan` fallback for items already stored.
- **Bump the collector version.**

### Step 2. Look before acting; never report what didn't happen (S–M)

1. **Undo on comments:**
   - Read the comment first (GitHub GET, Linear `comment(id)`).
   - **Not found:** check that the parent is visible (GitHub `GET repos/{repo}`, the Linear issue or team). Only if the parent is visible: "It was already deleted". Otherwise: "The connection can't see {repo} anymore. Nothing was deleted."
   - **Edited by someone else:** if the comment changed after Reno last knew it (GitHub `updated_at`, Linear `editedAt`, later than the capture, `agentEdit.at` and `commentEdit.at`), the confirm says "This comment was edited after the agent posted it (3:20 PM). Deleting it removes that edit too."
2. **One Undo at a time:** a lease (like `commentEditLease`), so the same item can't be undone twice at once.
3. **An audit of who acted:** `undone: { at, note, by: 'you' | 'workflow', runId? }`.
4. **Post correction:**
   - A confirm that names where the correction goes and as whom (your account, or Reno's app).
   - Right before posting, run the failing check again against now. If it holds now: "It's true now (#24 merged at 3:15 PM). Nothing to correct." Nothing is posted, and the statement resolves (step 4).
   - This needs the same read access the check uses. With no access, say so and don't post.
5. **Workflow Undo and correction steps:** at the end of the cancel window, `readyToChange` adds the same live re-check and the same "not found" rule, and skips with the reason.
6. **Corrections say only facts.** Remove the promises from `correction()`. For example: "Correction: #24 wasn't merged when this was posted (5:31 PM)."

### Step 3. Judge claims as said (S first, then M)

**First, small:**
- **Late first look:** a failure on a check's **first run**, more than 15 minutes after the message, where the subject changed after the message, becomes `unavailable: 'late'` ("Checked 54 min after the message, and #24 changed since").
  - Checks that ran on time and were pending or rechecked keep their result.
  - Recheck runs after a result never use this rule.
  - Add `'late'` to `unavailableReasons` **and** to the `claimCheck.unavailable` union in `convex/validators.ts`.
  - Leave it out of the `changeable` sets: a "Check again" would also be late.
- **Linear in-progress states:** "started" states (Staged, In QA, Ready to Deploy) and `duplicate` give "can't tell" for `issue.done`. Only backlog, unstarted and triage fail.
- **No hollow Verified:** `pr.exists` counts only when the quote says the PR exists or was opened (an `assertedBy` entry). Drop it for the PR's own title and body.

**Then, the real fix:**
- **Use the provider's timestamps for state checks:**
  - merged, closed and open: `merged_at`, `closed_at`;
  - approved: review `submitted_at`, plus dismissal events;
  - review requested: timeline events;
  - Linear issue done or state: `stateHistory`.
- **Use the provider's own send time where Reno has it:** the Slack `ts`, the comment's `created_at`. Treat ±2 minutes as "can't tell".
- **Checks without history** (branch contents, diff, file count) give "can't tell" when the subject changed after the message.
- **The late-first-look rule stays** as a safety net.

**Measure it:**
- A verdict test in CI: fake GitHub and Linear replies that change over time. Each case starts at +0, +1 h and +24 h and must end with the same verdict.
- A "Reno was right / wrong" button on each item with a false claim. Keep the answers in a small table that retention doesn't delete, with no message text.

### Step 4. Problems resolve themselves (S–M)

- **Statements:** add `resolved?: { at, reason: 'true_now' | 'holding_again' | 'fixed_in_edit' | 'message_gone', since? }`.
  - `true_now`: a `false` statement whose failing checks all hold later (the existing `later.heldAt`).
  - `holding_again`: a `broke_later` statement whose check holds again (`issue.done` reopened then done; Sentry quiet again).
  - `since` is the provider's time when known (`merged_at`, review `submitted_at`, Linear `completedAt`), else when Reno saw it. Add `since` to `later` in `ClaimCheck` and its validator.
- **`refreshAction`:** `claimAttention` ignores resolved statements. When every alarm on the item is resolved, set an action field `claimResolved: { at, reason }`.
- **Keep the history:**
  - `claimState` keeps the worst "as said" verdict, so filters and history still find it.
  - The row chip shows a muted "Resolved", and the claim reads "Didn't match when sent (5:31 PM). True since 3:15 PM."
  - `reviewed` is never changed by resolving.
  - `flagReasons` (it reads `claimState` for the "false claim" label) and `rowStatus` (it reads `claimAlarm(claimState)` for the chip) must treat a resolved alarm as history, not as a current reason. Otherwise the item detail would still say "Flagged by: false claim".
- **No action on resolved claims:**
  - `postCorrection` refuses: "It's true now".
  - `readyToChange` skips: "The claim is true now, so Reno left it alone".
- **Follow-up in the alert thread:**
  - When a resolved item already got a Slack alert, Reno replies once in that thread: "Update: #24 merged at 3:15 PM, so this is true now."
  - Today threads are found by item **and** destination, so to find every thread for an item, add `actionId` and an index to `notifications`.
  - The bot only replies in its own threads. Email gets no follow-up.

### Step 5. Link what the agent changes later (S)

- **Agent deletes:**
  - In ingest, a GitHub or Linear comment delete (`commentOperation === 'delete'`) finds the original by `refs.commentId`, using the same lookup as `sameSource`.
  - The original gets `live: { state: 'deleted', by: 'agent', at }`, its statements resolve as `message_gone`, and Undo is hidden.
  - The delete item stays in the record, linked both ways.
- **Agent edits that fix a claim:** this already works (old statements archived, claims read again). Add to the record: "An earlier version said '#24 is merged' (didn't match when sent). The agent edited it at 3:20 PM." The text comes from the archived statements.

### Step 6. See changes made outside Reno (M; GitHub and Linear now, Slack limited)

- **What it records:** `live: { state: 'present' | 'edited' | 'deleted' | 'unknown', by?: 'agent' | 'reno' | 'someone', at, checkedAt }` on the action.
- **How it reads:**
  - GitHub and Linear: one read per item, using the Step 2 rules ("not found" counts only with the parent visible).
  - Slack: only with the person's Slack token and the history scope for that conversation. Otherwise `unknown`, never "deleted".
- **When it reads:**
  - when you open an item (at most once every 5 minutes per item);
  - for items in Needs attention at +1 h, +6 h and +24 h;
  - always before any action.
  - Never for every item.
- **What it does with the result:**
  - **Deleted** → resolved as `message_gone`, and Undo is hidden.
  - **Edited by someone** → a note on the item. If the item has a claim alarm, read the claims again from the new text: one AI call, only when the text changed.
- **Later, on the hosted version:** webhooks (GitHub `issue_comment` edited/deleted, Linear comment webhooks, Slack `message_changed`/`message_deleted`) instead of reading.

### Step 7. Narrow claims (M)

- **Check only claims about state:** merged, closed, open, draft, CI, review requested, approved, issue done, issue state, Sentry quiet.
  - The others are `pr.diff_contains`, `pr.files_count`, `repo.file_contains`, `commit.touches`, `branch.contains`, `pr.links_issue`, `pr.exists` and `reno.posted`. They leave the reading prompt, or stay with "can't tell" as the only negative result. See decision 1.
- **Neutral words in `claimStateLabels`:**
  - "Verified" → "Matches {provider}"
  - "Not true" → "Didn't match when sent"
  - "Stopped holding" → "No longer holds"
  - "Partly verified" → "Partly matches"
- **Off by default** until the Step 3 bar is met: at least 95% of "didn't match" results rated right, over at least 20 ratings.

### Step 8. Always say why (M)

- One pure function in `packages/core`: `capability(item, verb, setup)` → `ready | setup | capture | provider-limit | none`, with a reason and a fix link.
- Use it in the item pane, the U key, menus, the claims section and workflow checks. Controls stay visible and disabled, with the reason.
- Show reasons for setup and capture gaps, not for things that can never be undone (pushes), to avoid clutter.

## Data changes

| Where | Change |
|---|---|
| `packages/core/claims.ts` + `convex/validators.ts` | Add `'late'` to unavailable reasons (both places). Add `later.since`. Statements get `resolved`. |
| `actions` (validators) | `claimResolved?: { at, reason }`, `live?: { state, by?, at, checkedAt }`, `undone.by` / `undone.runId` |
| `notifications` | `actionId?` + index `by_user_action` (alert threads per item) |
| `CheckResult` (core, not stored) | `changedAt?` for the late-first-look rule |
| New small table | Claim feedback (right/wrong, reason, check, lag). Kept past retention, no message text. |

Every field is optional, so existing rows stay valid. Nothing is migrated in bulk.

## Order and size

| Order | Step | Size | Why this order |
|---|---|---|---|
| 1 | Never lose or mislabel the record | S | The record is the product |
| 2 | Look before acting | S–M | Stops wrong writes in the person's name |
| 3a | Judge as said: the small part | S | Stops most false alarms |
| 4 | Resolve by themselves | S–M | Removes most of the noise, using data Reno already collects (`later.heldAt`) |
| 5 | Link agent changes | S | The data is already captured |
| 8 | Always say why | M | Every limit becomes visible |
| 3b | Judge as said: timestamps | M | The real accuracy fix |
| 7 | Narrow claims | M | After 3b, so the narrowed set is accurate |
| 6 | See outside changes | M | When outside edits and deletes prove common enough to matter |

## Tests that must exist before each step ships

- **Step 1:** collector tests for 413 (shorten → retry → no text → delete only at the end), compound pushes (new branch, rejected, `error` field), and Linear keys from the URL.
- **Step 2:** Undo with DELETE 404 + repo visible / not visible / GitHub down; Linear not found + issue visible / not visible; the edited-by-someone warning; corrections refused when the check holds now; workflow steps skipping when the claim is true now.
- **Step 3:** first-run late vs pending-then-fail (CI); Linear state types; `pr.exists` wording; then the time-based CI test.
- **Step 4:** `false` → later holds → `claimAttention` cleared, `claimState` kept, `reviewed` untouched; `broke_later` → holds again; a thread follow-up sent once.
- **Step 5:** an agent delete links to the original and resolves it; an edit that removes the false claim records "fixed in an edit".

All tests use fixture names (`acme/web`, `#24`, `ENG-12`).

## Decisions

Applied for the first build. Each one can be changed.

1. **Which claims stay checked:** only state claims (merged, closed, open, draft, CI, review requested, approved, issue done, issue state, Sentry quiet). Content claims (diff, files, branch, links, exists, posted) are listed as "Not checked".
2. **Follow-ups in Reno's own Slack alert threads** when an item resolves: on.
3. **Reading outside changes (step 6):** now, for GitHub and Linear. Slack only with the person's Slack token and history scope.
4. **Claims off by default:** yes, as today, until the accuracy bar is met.
