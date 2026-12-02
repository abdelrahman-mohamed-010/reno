# Slack: acting as you

Agents post to Slack **as the person** (through their own Slack connector), while Reno connects with a **bot token**.
Slack lets a token change only what its own identity posted, so the bot can't delete or edit those messages, and its
corrections come from the Reno app. An optional **user token** on the Slack connection closes that gap.

## What Slack allows

| | Bot token | User token (`xoxp-`) |
|---|---|---|
| Delete the agent's message | No: "a bot token … may delete only messages posted by that bot" ([chat.delete]) | Yes, if the workspace lets members delete their messages |
| Edit it | No | Yes, within the workspace's edit window; Slack shows "(edited)" ([chat.update]) |
| Read it | Channels the bot is in | Anything the person can see, **only with the history scopes** |
| Post a correction | As the Reno app | As the person |

- A user token comes from the same Slack app people already create for Reno: add **User Token Scopes**, reinstall,
  copy the **User OAuth Token**. It doesn't expire unless token rotation is on (12-hour tokens, which Reno refuses).
- User `chat:write` can't be narrowed: it can also post as the person anywhere they can post. Reno's safety is its
  own rules (below), and the connection says so.
- A self-created app installed in one workspace is an internal app, so Slack's 2025 limits for apps distributed
  outside the Marketplace don't apply. Reno Cloud will need a Marketplace app and an OAuth install instead.

[chat.delete]: https://docs.slack.dev/reference/methods/chat.delete
[chat.update]: https://docs.slack.dev/reference/methods/chat.update

## Decisions

- **Optional, on the existing Slack connection.** The bot token keeps sending alerts, digests and DMs. The user token
  is used for exactly three calls: `chat.delete` and `chat.update` on a message Reno captured the agent sending,
  and `chat.postMessage` for a correction in that message's thread. With `im:read`, also `conversations.info` on a
  direct message Reno captured that the bot isn't in, to name who it was with. Nothing else.
- **Scopes.** `chat:write` is required. The history scopes are optional and only for editing:
  `channels:history`, `groups:history`, `im:history`, `mpim:history`. Reno reads what it has from Slack and shows
  which kinds of conversation can be edited. `im:read` is optional and only names direct messages the bot can't see.
  Reno warns about any other scope.
- **Checks when you add it.** The token starts with `xoxp-`, `auth.test` passes, it belongs to the same Slack
  workspace as the bot, and it has `chat:write`. It's encrypted like every token and checked daily.
- **The exact message.** Undo and Edit need the channel ID and message timestamp from the agent's own send (or its
  permalink). Without them Reno says it can't be sure which message and leaves it alone.
- **Undo (delete).** One confirmed click in the inbox, or the workflow Undo step with "Delete Slack messages" switched
  on (off by default; the step's other rules still apply: a confirmed false claim, opt-in or approval, a cancel window).
- **Edit.** Like GitHub and Linear comments, Reno reads the message first and saves only if it hasn't changed since,
  so an edit never overwrites newer text. Reading needs the history scope for that kind of conversation; without it,
  Reno says which scope to add. It edits only messages whose author is the token's own user. The editor shows Slack's
  formatting as written (`*bold*`, `_italic_`), with mentions shown as names and saved back as mentions.
- **Corrections.** The suggested correction is written in the first person, so with a user token it's posted as you
  by default. A switch on the connection keeps it from the Reno app instead.
- **Capture.** Claude's Slack connector returns `message_context.message_ts` and `channel_id` (and `message_link`);
  the collector now records them, so its messages can be undone and edited too.

## Errors people see

| Slack says | Reno says |
|---|---|
| `cant_delete_message`, `cant_update_message` | Your Slack workspace doesn't let you delete (edit) this message. |
| `edit_window_closed` | Your workspace's time limit for editing messages has passed. |
| `message_not_found` (delete) | It was already deleted. |
| `channel_not_found`, `not_in_channel` | Your Slack account can't see that conversation. |
| `missing_scope` | Add the named scope under User Token Scopes, reinstall the app, and paste the new token. |
| `invalid_auth`, `token_revoked`, `account_inactive` | Your Slack user token stopped working. Replace it in Integrations. |
