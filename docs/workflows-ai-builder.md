# Building workflows with AI

In the workflow editor, **Ask Reno** opens a panel where the person describes a workflow in their own words
("ask me before deleting a GitHub comment with a false claim"). Reno's agent builds it on the canvas one step at a time
while its reply streams in. The person reviews the draft, then **applies** it, **discards** it, or keeps talking to
change it ("make it wait two hours first").

The builder only ever edits a **draft**. It can't save a workflow, turn one on, run it, send a message, switch "on its
own" on for a step that deletes or posts, or choose where Slack messages go. Applying is the person's action, and
Undo takes it back.

| Where | What |
| --- | --- |
| `convex/workflows/builder.ts` | The agent, its tools, and the public functions (`state`, `messages`, `send`, `stop`, `settle`, `newChat`, `openChat`, `history`). |
| `packages/core/workflows/draft.ts` | `applyDraftOp`: one tool call's change to a draft, checked by the same rules as the editor. `describeDraft`: the draft as the agent reads it. |
| `packages/core/workflows/guide.ts` | `nodeCatalog()`: every step type with what it does, its outputs and its settings as JSON Schema, for the agent's instructions. |
| `apps/web/src/features/workflows/hooks/use-builder.ts` | The panel's state, the streamed conversation, and applying a draft. |
| `apps/web/src/features/workflows/components/builder-panel.tsx` | The panel. |

## How a message becomes a draft

1. **Send.** `builder.send` checks the person owns the workflow, that AI is set up, the message (1 to 2,000
   characters) and the hourly limit. It saves the message in the workflow's conversation (a thread in the Convex Agent
   component), stores the editor's current workflow as the draft's starting point (`base`), starts a new
   **generation**, and schedules `generate`. The editor sends what is on screen, saved or not.
2. **Reply.** `generate` first checks the generation is still current, then reserves one AI call from the monthly
   budget, and runs `Agent.streamText` with the builder's tools. The reply's words are saved as stream deltas (word
   chunks, at most every 80 ms), so the panel shows them as they arrive, on any Reno server, through ordinary Convex
   queries.
3. **Tools.** Each tool call runs `builder.edit`, a mutation that applies one change to the stored draft with
   `applyDraftOp`: set the trigger, add, change, connect, disconnect or remove a step, or name the workflow. Every
   change goes through the node's zod settings and the graph rules the editor uses (real outputs only, nothing into
   the trigger, no loops, at most 40 steps), and the draft is tidied after each one. The tool returns what happened,
   or why it was refused, in words the model can act on ("n2 (logic.if) has no output "maybe". Its outputs: true,
   false."), and the model tries again.
4. **Canvas.** While the panel is open and a draft exists, the canvas shows the draft instead of the workflow, read
   only, from a separate editor store, zoomed to fit as it grows. The person's workflow and its autosave are not
   touched.
5. **End.** `builder.finished` marks the build **ready** when the draft changed (or was named), **idle** when it didn't
   (the person asked a question and got an answer), and **failed** with a readable error when the model failed before
   changing anything. A failure after some changes keeps them as **ready**, with the error shown.
6. **Review.** **Apply** replaces the editor's workflow with the draft in one undo step, takes its name, and autosaves
   it like any edit. **Discard** drops it. Both clear the draft (`builder.settle`); the conversation stays. A new
   message while a draft waits **refines that draft**; after apply or discard, the next message starts from the
   editor's workflow again.

## Choices, and why

- **The Convex Agent component** (`@convex-dev/agent` 0.7). It keeps the conversation, streams deltas through
  queries, runs tool calls with a Convex context, aborts streams, and reports token usage. It works the same on
  self-hosted Convex, needs no HTTP streaming endpoint, and a reloaded page picks the stream up where it was.
- **The same AI as claim checks** (`model/ai.ts`): Anthropic, Google, OpenAI or an OpenAI-compatible server, with
  `RENO_BUILDER_MODEL` for a different model. One key and one budget for all of Reno's AI. On servers set up with both
  `ANTHROPIC_API_KEY` and `GOOGLE_GENERATIVE_AI_API_KEY`, Ask Reno keeps using Gemini, as before.
- **Small edits instead of a whole workflow at once.** Each edit is checked on its own, a refusal names the exact
  problem, and the person watches the workflow grow step by step. A model writing the whole JSON at once fails as a
  whole and shows nothing until it ends.
- **Settings as a JSON string.** Some providers' function calling (Gemini's, for one) handles only simple parameter schemas, and settings differ
  per step. Each tool takes settings as one JSON object string, checked against that step's zod schema on the server.
  The instructions list each step's settings as JSON Schema (`z.toJSONSchema`), so the model knows the fields.
- **The same rules as the editor.** `applyDraftOp` reuses `parseDefinition`, `canConnect` and `checkWorkflow`, so the
  builder can't make a workflow the editor wouldn't, and "what's left to fill in" is the editor's own list.
- **A generation per message.** Stopping, or sending a new message, starts a new generation. Every tool call carries
  its generation, and `edit` refuses calls from an older one, so a reply that is still finishing can never change the
  draft after the person moved on.
- **Agent tools, not an MCP server.** The tools are internal to Reno's agent. Exposing the same draft edits as an MCP
  server (so Claude Code or Cursor could build workflows) is possible later; see [Later](#later).

## What the builder can and can't do

| It can | It can't |
| --- | --- |
| Read the draft, with what's left to fill in (`describe_workflow`) | Save the workflow, turn it on, or run it |
| Set the trigger, keeping its connections | Send a Slack message or an email, or mark, delete or post anything |
| Add, change, connect, disconnect and remove steps | Switch "on its own" on: `optIn` stays as it was, and new steps start off |
| Name the workflow | Choose where Slack messages go: `to` stays as it was; a new Slack step gets the workspace's default destination (Settings → Automation), or stays blank to fill in |
| Write a short headline for a Slack message or email, with fields like `{repository}` | Write the message body: Reno writes it from what it checked |
| Answer a question about workflows without changing anything | See activity, other workflows, tokens or other people's data |

Its instructions also ask it to put **Ask me first** before Undo or a correction, connected from "Approved", unless
the person asked for it to happen on its own. Even then, the person has to switch "on its own" on themselves before
the workflow can be turned on.

## Data

- `workflowBuilds`: one per chat: the person, workspace, workflow, the conversation's `threadId`, `status` (idle,
  building, ready, failed), `draft`, `base` (the workflow when the draft began), `name`, `error`, `generation` and
  `updatedAt`, plus the chat's `title` (its first message) and `closedAt`. A workflow has one open chat (no
  `closedAt`); the others are its history.
- The Agent component's own tables hold the conversation: threads, messages, and stream deltas.
- **New chat** (`builder.newChat`) moves the open chat to the history; **Chats** lists them, most recent first, loading
  more as you scroll (`builder.history`), and opening one (`builder.openChat`) moves the open chat to the history in
  turn. Neither is allowed while Reno builds or a draft waits for review: apply or discard it first.
- A workflow keeps its 30 most recent chats; starting another deletes the oldest. Deleting the workflow deletes all of
  them, and deleting the account sweeps every chat. The Agent component deletes a thread's messages and streams in the
  background (`deleteThreadAsync`).
- Drafts are cleared on apply or discard.

## Limits and cost

| Limit | Value |
| --- | --- |
| Message length | 2,000 characters |
| Messages per person | 40 an hour (`workflowBuilder` in `workflows/lib/limits.ts`); a refused message doesn't count |
| Monthly AI calls | Each message reserves one call from `RENO_AI_MONTHLY_CALLS` (default 5,000 a person, or `unlimited`), shared with claim checks; its tokens are recorded for the workflow's workspace |
| Model steps per message | 24 (each tool call is a step, then the reply) |
| Steps in a draft | 40, like any workflow |

## Edge cases

| Situation | What happens |
| --- | --- |
| No AI on the server, or a setting is wrong | The panel says what to set, naming the setting; `send` refuses with the same words. |
| The model can't call tools | "The model … can't use tools, which Ask Reno needs. Choose one that can in RENO_AI_MODEL." |
| Monthly AI calls used up | The reply fails with what to do; nothing changes. |
| Too many messages this hour | `send` refuses: "You've sent the builder a lot of messages this hour. Try again in a few minutes." |
| The key is rejected (401, 403) | "The AI key was rejected. Check RENO_AI_KEY on this Reno server." (or whichever setting holds the key) |
| The model isn't found (404) | "The AI model … wasn't found. Check RENO_AI_MODEL on this Reno server." (or the setting that named it) |
| The AI service is busy or over quota (429) | "The AI service is busy or over its quota. Try again in a minute." |
| Any other model failure | "The builder stopped unexpectedly. What it built so far is kept; send your message again to continue." The full error goes to the server log, cut to 500 characters. |
| A failed model call | The AI SDK ends the stream instead of throwing; `generate` catches the error through `onError`, so the build never sits in "building". |
| The model fails partway | What it built stays as a draft to review, with the error shown above Apply. |
| The model invents a step type, an output or a setting | The tool refuses with the real options; the model tries again. The panel shows the refusal as "tried again: …". |
| Settings aren't valid JSON, or not an object | Refused: "settings aren't valid JSON. Send a JSON object, like {"amount":2}." |
| A second trigger | Refused: a workflow has one trigger; `set_trigger` replaces it and keeps its connections. |
| A loop, a connection into the trigger, or a duplicate | Refused by the editor's connection rules. |
| More than 40 steps | Refused by the definition limits. |
| The model sets "on its own" | Ignored; the tool says it stays as it was and suggests Ask me first instead. |
| The model invents a Slack channel | Ignored; the default destination is used, or the field stays blank to fill in. |
| The person asks a question, not for a change | The model answers; nothing changed, so the build goes back to idle with nothing to review. |
| The person sends while a reply is running | `send` refuses ("Reno is still building"), and the composer is disabled while it builds. |
| **Stop** | Streams are aborted, the generation moves on, and later tool calls are refused ("Stopped: … Make no more changes."). What was built stays on screen to review. |
| Stopped before the reply began | `generate` sees the generation is old and returns without spending an AI call. |
| The draft is on the canvas | The canvas is read-only, a banner says it's Reno's draft, and the builder panel stays open with Apply and Discard. Undo, redo and delete are hidden until the draft is applied or discarded. |
| The panel is closed while it builds | Building goes on on the server. The canvas shows the person's workflow, editable. Reopening shows the progress and the draft. |
| The workflow changed after the draft began (edited with the panel closed, or in another tab) | Apply compares the editor's workflow with `base` (ignoring key order) and asks "Replace your recent changes?" before replacing it. Undo puts it back. |
| Two tabs | Both show the same conversation and draft live. Applying in one clears the draft for both; the editor's revision check handles the two autosaves. |
| Refining a draft | The new message changes the draft on screen; `base` stays the workflow from before the first message, so the conflict check still holds. |
| The workflow is deleted while it builds | The build and conversation are deleted; the agent's later edits find no build and are refused; `finished` ignores it. |
| The account is deleted | Every build and conversation is deleted with it. |
| The page reloads while a reply streams | The conversation loads from the thread and the stream continues from its saved deltas. |
| Applying a draft that still has blanks | Allowed, like any edit. The panel shows how many are left ("2 to fill in after"); the workflow can't be turned on until they're filled. |
| A long conversation | The latest 40 messages load first, with "Show earlier messages". |
| Prompt injection | The model reads only the person's own message and this workflow (including names and headlines the person wrote). Its tools only change a draft the person reviews, and it has no access to activity, tokens or other workflows. The worst outcome is a wrong draft, which the person discards. |
| Privacy | The message and the workflow's steps go to the server's AI provider, like claim checks. The self-hosting guide says so where the AI is set up. |

## Tests

- `packages/core/workflows.test.ts`, "drafts the AI builder edits": building step by step, every refusal and its
  wording, keeping "on its own" and Slack destinations, and that the catalog lists every step.
- `tests/workflows.test.ts`, "the AI builder": a scripted model (`mockModel` from the Agent component) calls the tools
  and replies; the test checks the draft, the conversation with each tool's result, ownership of the conversation,
  the "still building" guard, apply, a new chat and reopening the earlier one from the history, a missing key, a failed model, a stale generation's edit, and that
  a stale reply spends no AI call. Two details:
  - The mock model ends every step with "stop", but Gemini ends a step that calls tools with "tool-calls"
    (`@ai-sdk/google` maps it that way), and that is what makes the Agent keep each step in the conversation. The
    test wraps the mock to report it the same way.
  - These tests use real timers: stream deltas flush on a real timer, which fake timers would freeze.
- `tests/workflow-editor.test.ts`: applying a draft is one undo step.

Not covered by automated tests: a real model call (it needs a key), and the panel in a browser. Check those by hand
after changing the instructions or the tools: send each of the panel's ideas, stop a reply halfway, refine a draft,
and apply one after editing the workflow with the panel closed.

## Later

- Expose the same draft edits as an MCP server, so Claude Code or Cursor can build a Reno workflow from a chat.
- Highlight what each reply added or changed on the canvas.
- Let the person fill blanks from the panel (pick the Slack channel inline) instead of after applying.
