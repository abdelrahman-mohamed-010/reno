# Decisions

- **Design.** Reno uses the supplied HTML for the split-pane inbox, detail cards, semantic colors, type, and both themes. Shared Tailwind recipes and tokens live in `packages/ui`. Radix provides controls and dialog behavior.
- **Authentication and workspaces.** Convex Auth owns email and password accounts, sessions, and password hashing. Activity, settings, and integration credentials are scoped to a workspace. Device pairing is scoped to the account, and devices route activity using linked local folders.
- **Capture.** Claude Code hooks send bounded tool metadata, session lifecycle events, and selected outgoing message or comment text. The server checks the linked folder and workspace capture rules before saving an action. Event IDs make retries safe. Machine credentials are hashed on Convex and protected locally by Windows DPAPI, macOS Keychain, or Linux Secret Service.
- **Integrations.** Reno encrypts provider credentials with AES-GCM on Convex and exposes connection status to the browser. Slack sends the messages workflows ask for (alerts, digests, session summaries) to the DM or channel each step names, with quiet hours and server-side deduplication.
