// What each step does, in words an AI model reads when it builds a workflow for someone (convex/workflows/builder.ts).
// Kept next to the node definitions so a new node type can't be added without describing it.
import { z } from 'zod';
import { nodeSettings, nodeSpecs, nodeTypes, type NodeType } from './nodes';

export const nodeGuide: Record<NodeType, string> = {
  'trigger.action': 'Starts when an agent (Claude Code or Cursor) does something Reno records: a comment, a pull request, a push, a Slack message, a Linear issue. Narrow it with apps, categories (the kinds of action, as in capture rules) and agents; empty lists mean any.',
  'trigger.write_failed': 'Starts when an agent’s call returns an error, such as a rejected push or a Slack message that didn’t send. Narrow it with apps.',
  'trigger.claim_false': 'Starts when Reno confirms a claim an agent made is false (checked twice). With alsoWhenItBreaks, also when a claim that was true stops holding. The only trigger steps that delete or post may follow.',
  'trigger.claim_broke': 'Starts when a claim Reno verified later stops holding: a revert, CI turning red, an error coming back.',
  'trigger.claim_unsure': 'Starts when Reno could check a claim only partly (partly) or not at all (cant_tell).',
  'trigger.sentry_returned': 'Starts when a Sentry issue an agent resolved gets new events.',
  'trigger.session_ended': 'Starts when an agent session ends. Carries the session (repo, branch, duration, and chronological timeline of actions), not a single action.',
  'trigger.schedule': 'Starts at a time: daily, on weekdays, or weekly on a day (0 is Sunday), at HH:MM in a time zone. Carries no action: messages after it are a digest.',
  'logic.if': 'Goes to output "true" when its rules match, "false" when they don’t. Rules check app, category, result, agent, repository, organization (the part before the slash), branch (a push’s branch; * stands for any text), slack_channel, slack_dm (a Slack message went to a DM), slack_mention (people @mentioned in Slack), their_night (it was 10 PM to 7 AM where someone the Slack message was for is: the DM’s other person or those @mentioned), text (whole words or phrases in what the agent wrote), claim_state, failed_check, needs_attention, reviewed or quiet_hours; match all or any. Leave slack_channel and slack_mention values empty: the person picks them.',
  'logic.filter': 'Continues on "main" only when its rules match; otherwise that branch ends. Same rules as If.',
  'logic.wait': 'Waits a number of minutes, hours or days (at most 7 days) before the steps after it. Other branches carry on.',
  'logic.once': 'Only once per… : the first run for the same repository, app, item or the whole workflow (per) within a window takes "first"; repeats take "repeat". Use it to stop noisy alerts.',
  'logic.approval': 'Ask me first: waits for the person to approve or decline in Reno, up to a number of hours, then continues on "approved", "declined" or "expired" (no answer). Put it before steps that delete or post, connected from "approved".',
  'logic.stop': 'Stop: ends its branch on purpose (scope "branch"), or the whole run including steps still waiting on other branches (scope "run"). Has no outputs.',
  'ev.ci': 'Checks CI on the pull request or commit the event is about. Outputs "passed", "failed", "unknown". waitForResult keeps checking for up to an hour while CI runs. Needs GitHub.',
  'ev.pull_request': 'Checks the pull request the event is about. Outputs "open", "merged", "closed", "unknown". Needs GitHub.',
  'ev.branch': 'Checks whether the session’s branch has commits not in the default branch. Outputs "merged", "unmerged", "unknown". Needs GitHub.',
  'ev.sentry': 'Counts events for the Sentry issue the event is about, since the action, in the last hour or day. Outputs "above" (more than threshold), "within", "unknown". Needs Sentry.',
  'act.slack': 'Sends a Slack message: Reno writes it from the event (an alert, the claim with evidence, a chronological session timeline with links, or a digest). "note" is an optional custom headline/intro (up to 1000 chars, multiline allowed) with fields like {repository}, {branch}, {agent}, {title}, {claim}, {result}, {action_count}, {attention_count}, {duration}, {link}. format "detailed" or "short". quietHours "wait" or "send". Never set "to": the person chooses where it goes.',
  'act.email': 'Sends an email to the person, written like the Slack message. Same note, format and quietHours settings.',
  'act.webhook': 'Sends a signed HMAC-SHA256 JSON HTTP POST payload (item, claim, chronological session timeline, or digest) to a custom HTTPS endpoint (n8n, Zapier, CI, internal API). Optional "note" (with template fields) and format "detailed" or "short". Never set "url" or "signingSecret": the person enters those themselves.',
  'act.comment': 'Posts a Markdown comment on the linked GitHub PR/issue and/or Linear issue. target "auto" (where it happened, or both on a session), "github", "linear", or "both". "note" is an optional custom comment/header with template fields; includeSummary (default true) appends Reno’s structured summary or session timeline. Needs GitHub and/or Linear.',
  'act.github_request_review': 'Requests GitHub pull request reviewers (usernames without @), teamReviewers (team slugs without org/), and/or matches the repository’s CODEOWNERS file (useCodeowners: true) for changed files. Needs GitHub.',
  'act.github_draft_pr': 'Converts an open GitHub pull request to Draft so it can’t be merged before human review. Optional "note" (with template fields) posts a comment on the PR explaining why. Needs GitHub.',
  'act.mark': 'Marks the item: as "attention" puts it in Needs attention with this workflow as the reason; "reviewed" marks it reviewed (never hides a problem Reno found).',
  'act.undo': 'Undoes the agent’s action after a cancel window: deletes its comment, closes its pull request (pullRequests), trashes its Linear issue (issues) or deletes its Slack message (slackMessages, which needs the person’s Slack account added in Integrations). Only after trigger.claim_false. Never set optIn; put Ask me first before it instead.',
  'act.correction': 'Posts Reno’s correction where the agent made the false claim, after a cancel window. Only after trigger.claim_false. Never set optIn; put Ask me first before it instead.',
  'act.recheck': 'Checks a claim again (the checks that couldn’t run before). Outputs "changed", "same", "unknown". Needs a claim trigger.',
};

/** The catalog an AI model reads: each step's type, what it does, its outputs and its settings as JSON Schema. */
export function nodeCatalog() {
  return nodeTypes.map((type) => {
    const outputs = nodeSpecs[type].outputs.map(({ id }) => id);
    const settings = z.toJSONSchema(nodeSettings[type], { io: 'input', unrepresentable: 'any' });
    return `- ${type}: ${nodeGuide[type]}\n  outputs: ${outputs.length ? outputs.join(', ') : 'none'}\n  settings: ${JSON.stringify(settings)}`;
  }).join('\n');
}
