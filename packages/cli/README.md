# Reno collector

Use **Copy setup command** in Reno and run it from any folder on the device running Claude Code. The command uses `npx`. Reno installs a copy in `~/.reno-collector` so hooks survive npm cache changes. Developers can also use `pnpm collect` from a Reno checkout.

```sh
node ~/.reno-collector/agent-review.mjs status
node ~/.reno-collector/agent-review.mjs repair
node ~/.reno-collector/agent-review.mjs logout
```

The collector adds asynchronous Claude Code hooks for session start, tool success, tool failure, and session end. It preserves other hooks and removes its own entries on logout.

Run a fresh setup command to upgrade an existing link on the same Reno account. Run `repair` to reinstall hooks with the currently installed version.

In a workspace’s settings, link a full folder path on the selected device. The collector confirms the link on the next Claude Code event or when you run `status`. It routes each event using the working directory Claude Code reports, with the deepest linked parent taking precedence. Events from other folders stay out of Reno.

Unlinking a folder keeps activity already in Reno. The device discards older queued events after an unlink to prevent their routing to a broader folder link.

Reno checks the standard Claude settings directory and custom `CLAUDE_CONFIG_DIR` paths in supported editors’ user-level extension settings. For an extra profile defined only in a specific workspace or terminal, run the setup command with `CLAUDE_CONFIG_DIR` set to that profile. The extension reads hooks from its selected settings file.

```powershell
$env:CLAUDE_CONFIG_DIR = "$env:USERPROFILE\.claude-cursor"
node "$env:USERPROFILE\.reno-collector\agent-review.mjs" repair
```

The collector sends a session ID, timestamps, tool name, success or failure, and available source identifiers. It can include redacted outbound Slack and Linear text or GitHub comment text when available, and the redacted statement of a change to a database outside the machine (never a read, never a local database, never connection credentials). It reads local Git metadata to associate a repository, branch, and deployment commit. The server applies workspace capture rules before saving actions.

For `gh pr comment` and `gh issue comment`, Reno can capture literal inline text and exact comment links reported by the CLI. The collector keeps local body files private. A connected GitHub account can read the current comment from its exact link on demand.

The local queue retries while active and resumes on the next hook or `status`. When Reno refuses an action as too large, the collector sends it again with its text shortened, then without its text, so the action is still recorded. Windows protects the machine token using DPAPI under the current account. macOS uses Keychain. Linux requires `secret-tool` and a running Secret Service.
