# Security policy

Reno holds tokens that can act on GitHub, Linear, Slack and Sentry, and it sees what coding agents do on people's machines. We take reports seriously and answer every one.

## Reporting a vulnerability

Please **don't open a public issue**. Report it privately through [GitHub's private vulnerability reporting](https://github.com/abdelrahman-mohamed-010/reno/security/advisories/new).

Include what you found, how to reproduce it, and what an attacker could do with it. You'll get a first reply within 3 working days, and we'll keep you updated until it's fixed. Once a fix ships, we'll credit you in the advisory unless you'd rather not be named.

## Scope

In scope:

- The web app, the Convex backend (`convex/`), and the collector (`packages/cli`)
- How Reno stores, decrypts and uses integration tokens
- Anything that lets one account read or change another account's or workspace's data
- Undo, or any other action Reno takes on a connected service

Out of scope: problems that need an already-compromised device or Convex account, denial of service through volume alone, and findings from automated scanners without a working example.

## Supported versions

Security fixes go to the latest release on `main`. If you run your own copy, deploy again to pick them up.

## How Reno protects your data

- Integration tokens are encrypted with `RENO_ENCRYPTION_KEY` before they're stored. They're decrypted only on the server, when Reno calls that service, and never sent to the browser.
- Reno asks for read access to check claims, and uses write access only for an Undo you confirm.
- The collector sends only shell and MCP actions from folders you linked, with known secret formats redacted on the device.
