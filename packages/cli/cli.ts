#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { hostname, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser';
import { agents, collectorVersion, redact, type Agent } from '../core/index';
import { captureSchema } from '../core/capture-schema';
import { folderRoute } from '../core/folders';
import { credential } from './credential';
import { codexHookNames, cursorHookNames, enrich, hookNames, isCursorPayload, normalizeAll, normalizeCodexAll, normalizeCursorAll } from './hooks';
import { deliver } from './ingest';
import { configuredClaudeProfiles } from './editor-profiles';
import { inspectFolders, resolveFolder } from './folder-routing';

const hookHome = ['capture', 'flush'].includes(process.argv[2] ?? '') && process.argv[3] === '--collector-home'
  ? process.argv[4] : undefined;
const directory = resolve(hookHome ?? process.env.RENO_COLLECTOR_HOME ?? join(homedir(), '.reno-collector'));
const queue = join(directory, 'queue');
// <time>-<call>[-<write>]-<pid>.json: a command's second and later writes add their position.
const queueFile = /^\d+-[a-f0-9]{64}(?:-\d+)?-\d+\.json$/;
const configFile = join(directory, 'config.json');
const installedCollector = join(directory, 'agent-review.mjs');
const tokenStore = credential(directory);
const executable = fileURLToPath(import.meta.url);
const errors = z.object({
  url: z.string().url(), hookCommand: z.string().optional(), hookProfiles: z.array(z.string()).default([]),
  // The agents this device records, sent to Reno when the collector checks in.
  agents: z.array(z.enum(agents)).default([]),
});
const queued = z.object({ record: captureSchema, cwd: z.string().optional(), dir: z.string().optional(), dirUnknown: z.boolean().optional(),
  remote: z.string().max(200).optional() });
const folderResponse = z.object({
  folders: z.array(folderRoute).max(100), revision: z.number().int().nonnegative(), removedAt: z.number().int().optional(),
});
const config = () => errors.parse(JSON.parse(readFileSync(configFile, 'utf8')));
const windows = process.platform === 'win32';
const quote = (path: string) => `'${path.replaceAll("'", windows ? "''" : "'\\''")}'`;
const command = `${windows ? '& ' : ''}${quote(process.execPath)} ${quote(installedCollector)} capture --collector-home ${quote(directory)}`;
/** How to move a linked machine to another Reno: unlink, then run the new setup command again. */
const switchSteps = (linked: string) => `This device is already linked to ${linked}. To link it here instead:
  1. Unlink it: node ${windows ? `"${installedCollector}"` : quote(installedCollector)} logout
  2. Run this setup command again.
Unlinking drops actions not sent yet, so do it while no agent is running.`;

function readObject(value: unknown): Record<string, unknown> {
  return z.record(z.string(), z.unknown()).parse(value);
}
function ownsHook(entry: Record<string, unknown>, previous?: string) {
  const value = entry.command;
  if (typeof value !== 'string' || entry.type !== 'command') return false;
  if (value === command || value === previous) return true;
  // Older builds referenced the downloaded file and used Claude's default shell.
  if (entry.async !== true || entry.timeout !== 10 || entry.shell !== undefined) return false;
  const legacy = windows
    ? value.match(/^"[^"]+[\\/]node(?:\.exe)?" "([^"]+)" capture$/i)?.[1]
    : value.match(/^'[^']+\/node' '([^']+)' capture$/)?.[1];
  return Boolean(legacy && /[\\/](?:agent-review\.mjs|reno[\\/]packages[\\/]cli[\\/]dist[\\/]cli\.mjs)$/i.test(legacy));
}

// Cursor's own agent: user-level hooks in ~/.cursor/hooks.json. See https://cursor.com/docs/agent/hooks.
const cursorHooksFile = join(homedir(), '.cursor', 'hooks.json');
const cursorCommand = `${command} --cursor`;
// Matchers keep the hook off file reads and edits: only shell and MCP calls can act outside the machine.
const cursorMatchers: Partial<Record<typeof cursorHookNames[number], string>> = { postToolUse: '^Shell$', postToolUseFailure: '^(Shell|MCP:.*)$' };
const ownsCursorHook = (entry: Record<string, unknown>) => typeof entry.command === 'string' &&
  /agent-review\.mjs['"]? capture\b/.test(entry.command) && / --cursor$/.test(entry.command);

/** Adds or removes Reno's Cursor hooks. Cursor support is optional: problems here never block Claude Code. */
function updateCursorHooks(add: boolean) {
  if (add && !existsSync(join(homedir(), '.cursor'))) return 'not-installed';
  const original = existsSync(cursorHooksFile) ? readFileSync(cursorHooksFile, 'utf8') : null;
  if (!add && original === null) return 'unchanged';
  try {
    const bom = original?.startsWith('﻿') ? '﻿' : '';
    const initial = original?.slice(bom.length) ?? '{}\n';
    const issues: ParseError[] = [];
    const settings = readObject(parse(initial, issues, { allowTrailingComma: true }) ?? {});
    if (issues.length) throw new Error('invalid JSON');
    const hooks = settings.hooks ? readObject(settings.hooks) : {};
    const format = { formattingOptions: { insertSpaces: true, tabSize: 2, eol: initial.includes('\r\n') ? '\r\n' : '\n' } };
    let document = initial;
    if (add && settings.version === undefined) document = applyEdits(document, modify(document, ['version'], 1, format));
    for (const event of cursorHookNames) {
      const entries = z.array(z.unknown()).parse(hooks[event] ?? []);
      const rest = entries.filter((entry) => !ownsCursorHook(readObject(entry)));
      const matcher = cursorMatchers[event];
      const next = add ? [...rest, { command: cursorCommand, timeout: 10, ...(matcher && { matcher }) }] : rest;
      if (JSON.stringify(entries) === JSON.stringify(next)) continue;
      document = applyEdits(document, modify(document, ['hooks', event], next.length || add ? next : undefined, format));
    }
    if (document === initial) return 'unchanged';
    mkdirSync(resolve(cursorHooksFile, '..'), { recursive: true });
    atomicWrite(cursorHooksFile, bom + document);
    return add ? 'installed' : 'removed';
  } catch {
    console.error(`Reno couldn’t update ${cursorHooksFile}. Claude Code capture still works; fix that file and run setup again to add Cursor.`);
    return 'failed';
  }
}

// OpenAI Codex, the CLI and the desktop app: user-level hooks in $CODEX_HOME/hooks.json (~/.codex/hooks.json).
// See https://developers.openai.com/codex/hooks. Codex runs a hook only after the person approves it once (/hooks in
// the CLI, Settings → Hooks in the app). The approval covers the hook's definition, not the collector file, so updating
// the collector keeps it, as long as the command below never changes.
const codexHome = () => resolve(process.env.CODEX_HOME || join(homedir(), '.codex'));
// On Windows, Codex runs hooks with cmd.exe /C: double quotes, no call operator.
const codexCommand = windows
  ? `"${process.execPath}" "${installedCollector}" capture --collector-home "${directory}" --codex`
  : `${command} --codex`;
// Only shell commands and MCP tools can act outside the machine; file edits and reads never start the collector.
const codexMatcher = 'Bash|mcp__.*';
const ownsCodexHook = (entry: Record<string, unknown>) => [entry.command, entry.commandWindows].some((value) =>
  typeof value === 'string' && /agent-review\.mjs['"]? capture\b/.test(value) && / --codex$/.test(value));

/** Adds or removes Reno's Codex CLI hooks. Codex support is optional: problems here never block the other agents. */
function updateCodexHooks(add: boolean) {
  const home = codexHome();
  const file = join(home, 'hooks.json');
  if (add && !existsSync(home)) return 'not-installed';
  const original = existsSync(file) ? readFileSync(file, 'utf8') : null;
  if (!add && original === null) return 'unchanged';
  try {
    const bom = original?.startsWith('﻿') ? '﻿' : '';
    const initial = original?.slice(bom.length) ?? '{}\n';
    const issues: ParseError[] = [];
    const settings = readObject(parse(initial, issues, { allowTrailingComma: true }) ?? {});
    if (issues.length) throw new Error('invalid JSON');
    const hooks = settings.hooks ? readObject(settings.hooks) : {};
    const format = { formattingOptions: { insertSpaces: true, tabSize: 2, eol: initial.includes('\r\n') ? '\r\n' : '\n' } };
    let document = initial;
    for (const event of codexHookNames) {
      const groups = z.array(z.unknown()).parse(hooks[event] ?? []);
      const rest = groups.flatMap((value) => {
        const group = readObject(value);
        const entries = z.array(z.unknown()).parse(group.hooks ?? []);
        const keep = entries.filter((entry) => !ownsCodexHook(readObject(entry)));
        return entries.length !== keep.length && keep.length === 0 ? [] : [{ ...group, hooks: keep }];
      });
      // In the background, so the agent never waits on Reno. Codex always waits for SessionEnd, so that one is short.
      const handler = { type: 'command', command: codexCommand, timeout: event === 'SessionEnd' ? 5 : 10, ...(event !== 'SessionEnd' && { async: true }),
        statusMessage: 'Recording for Reno' };
      const next = add ? [...rest, { ...(event === 'PostToolUse' && { matcher: codexMatcher }), hooks: [handler] }] : rest;
      if (JSON.stringify(groups) === JSON.stringify(next)) continue;
      document = applyEdits(document, modify(document, ['hooks', event], next.length || add ? next : undefined, format));
    }
    if (document === initial) return 'unchanged';
    mkdirSync(home, { recursive: true });
    atomicWrite(file, bom + document);
    return add ? 'installed' : 'removed';
  } catch {
    console.error(`Reno couldn’t update ${file}. Claude Code and Cursor capture still work; fix that file and run setup again to add Codex CLI.`);
    return 'failed';
  }
}

/** One line per agent, so it is clear what this device captures. */
function agentReport(claudeFiles: number, cursor: ReturnType<typeof updateCursorHooks>, codex: ReturnType<typeof updateCodexHooks>) {
  const cursorLine = cursor === 'installed' || cursor === 'unchanged' ? 'Cursor: hooks installed in ~/.cursor/hooks.json.'
    : cursor === 'not-installed' ? 'Cursor: not found on this device. Run the setup command again after installing it.'
      : 'Cursor: not set up (see the message above). Claude Code capture is unaffected.';
  const codexLine = codex === 'installed' ? 'Codex CLI: hooks added to ~/.codex/hooks.json. Approve them once: run /hooks in Codex CLI.'
    : codex === 'unchanged' ? 'Codex CLI: hooks installed in ~/.codex/hooks.json. If it hasn’t recorded anything yet, approve them with /hooks in Codex CLI.'
      : codex === 'not-installed' ? 'Codex CLI: not found on this device. Run the setup command again after installing it.'
        : 'Codex CLI: not set up (see the message above). The other agents are unaffected.';
  return `Claude Code: hooks installed in ${claudeFiles} settings file(s).\n${cursorLine}\n${codexLine}`;
}

/** The agents this device records, for the Link agents page. Saved with the link, sent when the collector checks in. */
function installedAgents(claudeFiles: number, cursor: ReturnType<typeof updateCursorHooks>, codex: ReturnType<typeof updateCodexHooks>): Agent[] {
  const set = (state: string) => state === 'installed' || state === 'unchanged';
  return [...(claudeFiles ? ['claude' as const] : []), ...(set(cursor) ? ['cursor' as const] : []), ...(set(codex) ? ['codex' as const] : [])];
}

function atomicWrite(path: string, contents: string | Buffer) {
  const temp = `${path}.reno-${process.pid}`;
  writeFileSync(temp, contents, { mode: 0o600, flag: 'wx' });
  try { renameSync(temp, path); }
  catch (error) { unlinkSync(temp); throw error; }
}

function installCollector() {
  if (resolve(executable) !== installedCollector) atomicWrite(installedCollector, readFileSync(executable));
}

function installPlan(path: string, add: boolean, previous?: string) {
  const original = existsSync(path) ? readFileSync(path, 'utf8') : null;
  if (!add && original === null) return;
  const bom = original?.startsWith('\uFEFF') ? '\uFEFF' : '';
  const initial = original?.slice(bom.length) ?? '{}\n';
  const issues: ParseError[] = [];
  const parsed: unknown = parse(initial, issues, { allowTrailingComma: true });
  if (issues.length) throw new Error(`Claude settings contain invalid JSON in ${path}.`);
  const settings = readObject(parsed);
  const hooks = settings.hooks ? readObject(settings.hooks) : {};
  let document = initial;
  for (const event of [...hookNames, 'Stop']) {
    const install = add && event !== 'Stop';
    const groups = z.array(z.unknown()).parse(hooks[event] ?? []);
    const rest = groups.flatMap((value) => {
      const group = readObject(value);
      const entries = z.array(z.unknown()).parse(group.hooks ?? []);
      const keep = entries.filter((entry) => {
        const item = readObject(entry);
        if (ownsHook(item, previous)) return false;
        if (install && item.type === 'command' && typeof item.command === 'string' &&
            /[\\/]agent-review\.mjs['"] capture(?:$| --collector-home )/i.test(item.command)) {
          throw new Error(`A different Reno collector is already installed in ${path}.`);
        }
        return true;
      });
      return entries.length !== keep.length && keep.length === 0 ? [] : [{ ...group, hooks: keep }];
    });
    const next = install ? [...rest, {
      hooks: [{ type: 'command', command, async: true, timeout: 10, ...(windows && { shell: 'powershell' }) }],
    }] : rest;
    if (JSON.stringify(groups) === JSON.stringify(next)) continue;
    const edits = modify(document, ['hooks', event], next, {
      formattingOptions: { insertSpaces: true, tabSize: 2, eol: initial.includes('\r\n') ? '\r\n' : '\n' },
    });
    document = applyEdits(document, edits);
  }
  if (document !== initial) return { path, original, next: bom + document };
}

function updateHooks(paths: string[], add: boolean, previous?: string) {
  const plans = paths.flatMap((path) => {
    const plan = installPlan(path, add, previous);
    return plan ? [plan] : [];
  });
  const applied: typeof plans = [];
  try {
    for (const plan of plans) {
      mkdirSync(resolve(plan.path, '..'), { recursive: true });
      atomicWrite(plan.path, plan.next);
      applied.push(plan);
    }
  } catch (error) {
    for (const plan of applied.reverse()) {
      if (readFileSync(plan.path, 'utf8') !== plan.next) continue;
      if (plan.original === null) unlinkSync(plan.path);
      else atomicWrite(plan.path, plan.original);
    }
    throw error;
  }
}

function kick() {
  const program = existsSync(installedCollector) ? installedCollector : executable;
  const child = spawn(process.execPath, [program, 'flush', '--collector-home', directory], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  child.unref();
}
async function post(url: string, endpoint: string, token?: string, body?: unknown) {
  return fetch(new URL(endpoint, url), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4000),
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function init(args: string[]) {
  const { values } = parseArgs({ args, options: { url: { type: 'string' }, code: { type: 'string' } } });
  if (!values.url || !values.code) throw new Error('Open Reno → Link agents to get a setup command.');
  const url = new URL(values.url);
  if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))) {
    throw new Error('Use HTTPS or a loopback Reno URL.');
  }
  const current = existsSync(configFile) ? config() : undefined;
  if (current) {
    if (current.url !== url.origin) throw new Error(switchSteps(`another Reno (${current.url})`));
    const reply = await post(url.origin, '/pair', tokenStore.get(), { code: values.code, label: redact(hostname()).slice(0, 80) });
    if (reply.status === 409) throw new Error(switchSteps('another Reno account'));
    if (!reply.ok) throw new Error('Reno couldn’t confirm the link. Generate a fresh setup command.');
    installForProfiles(current);
    return;
  }
  const hookProfiles = configuredClaudeProfiles();
  const reply = await post(url.origin, '/pair', undefined, { code: values.code, label: redact(hostname()).slice(0, 80) });
  if (!reply.ok) throw new Error('Reno couldn’t link this device. Copy a fresh setup command from Link agents.');
  const { token } = z.object({ token: z.string() }).parse(await reply.json());
  mkdirSync(queue, { recursive: true, mode: 0o700 });
  try {
    tokenStore.put(token);
    installCollector();
    writeFileSync(configFile, JSON.stringify({ url: url.origin, hookCommand: command, hookProfiles }), { mode: 0o600, flag: 'wx' });
    updateHooks(hookProfiles, true);
  } catch {
    await post(url.origin, '/machine/logout', token).catch(() => undefined);
    try { tokenStore.remove(); } catch { /* Linking has failed before a token was stored. */ }
    if (existsSync(configFile)) unlinkSync(configFile);
    throw new Error('Could not install Reno hooks or store the credential in your OS keychain.');
  }
  const cursor = updateCursorHooks(true);
  const codex = updateCodexHooks(true);
  atomicWrite(configFile, JSON.stringify({ ...config(), agents: installedAgents(hookProfiles.length, cursor, codex) }));
  kick();
  console.log(`Reno is linked.
${agentReport(hookProfiles.length, cursor, codex)}`);
}

function installForProfiles(current: z.infer<typeof errors>) {
  const paths = configuredClaudeProfiles();
  installCollector();
  updateHooks(paths, true, current.hookCommand);
  const hookProfiles = [...new Set([...current.hookProfiles, ...paths])];
  const cursor = updateCursorHooks(true);
  const codex = updateCodexHooks(true);
  atomicWrite(configFile, JSON.stringify({ url: current.url, hookCommand: command, hookProfiles, agents: installedAgents(paths.length, cursor, codex) }));
  kick();
  console.log(`Reno updated this device. The existing device link is active.
${agentReport(paths.length, cursor, codex)}`);
}

async function repair() {
  if (!existsSync(configFile)) throw new Error('This device isn’t linked. Copy the setup command from Link agents in Reno.');
  const current = config();
  const response = await post(current.url, '/machine/status', tokenStore.get());
  if (!response.ok) throw new Error('Reno couldn’t verify this device’s link.');
  installForProfiles(current);
}

async function capture() {
  if (!existsSync(configFile)) return;
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 2_000_000) return;
  }
  const payload: unknown = JSON.parse(input);
  const fromCursorHook = process.argv.includes('--cursor');
  if (fromCursorHook) process.stdout.write('{}');
  // Codex: only its own hook, which says so. It prints nothing: Codex adds a SessionStart hook's output to the chat.
  if (process.argv.includes('--codex')) return queueRecords(normalizeCodexAll(payload));
  // Cursor also runs Claude Code's hooks, with Cursor-shaped input. Only Reno's own Cursor hook records those,
  // so an action is never captured twice.
  if (isCursorPayload(payload) && !fromCursorHook) return;
  return queueRecords(isCursorPayload(payload) ? normalizeCursorAll(payload) : normalizeAll(payload));
}

function queueRecords(records: ReturnType<typeof normalizeAll>) {
  if (!records.length) return;
  mkdirSync(queue, { recursive: true, mode: 0o700 });
  for (const parsed of records) {
    const path = join(queue, `${parsed.record.at}-${parsed.record.id.replaceAll(':', '-')}-${process.pid}.json`);
    writeFileSync(`${path}.tmp`, JSON.stringify(parsed), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  }
  kick();
}

async function syncFolders(url: string, token: string) {
  // Which collector this is and which agents it records, for the Link agents page.
  const response = await post(url, '/machine/folders', token, { checks: [], collector: { version: collectorVersion, agents: config().agents } });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error('Folder links could not be refreshed.');
  const { folders, revision, removedAt } = folderResponse.parse(await response.json());
  const inspected = inspectFolders(folders);
  const previous = new Map(folders.map(({ id, status }) => [id, status]));
  const checks = inspected.checks.filter(({ id, status }) => previous.get(id) !== status);
  if (checks.length) {
    const updated = await post(url, '/machine/folders', token, { checks, revision });
    if (updated.status === 401) return null;
    if (!updated.ok) throw new Error('Folder checks could not be saved.');
    const active = folderResponse.parse(await updated.json());
    if (active.revision !== revision) throw new Error('Folder links changed while checking them.');
    const confirmedIds = new Set(active.folders.filter(({ status }) => status === 'linked').map(({ id }) => id));
    return { revision, removedAt, folders: inspected.folders.filter(({ route, blocked }) => blocked || confirmedIds.has(route.id)) };
  }
  return { revision, removedAt, folders: inspected.folders };
}

async function flush() {
  const lock = join(directory, 'flush.lock');
  let fd: number;
  try { fd = openSync(lock, 'wx'); }
  catch {
    if (Date.now() - statSync(lock).mtimeMs > 180_000) unlinkSync(lock);
    return;
  }
  try {
    const { url } = config();
    const token = tokenStore.get();
    for (let attempt = 0; attempt < 7; attempt += 1) {
      let routes: Awaited<ReturnType<typeof syncFolders>>;
      try { routes = await syncFolders(url, token); }
      catch {
        await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
        continue;
      }
      if (routes === null) return;
      const files = readdirSync(queue).filter((name) => queueFile.test(name)).sort();
      if (files.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        if (!readdirSync(queue).some((name) => name.endsWith('.json'))) return;
        continue;
      }
      let retry = false;
      for (const file of files.slice(0, 100)) {
        const path = join(queue, file);
        const parsed = queued.safeParse(JSON.parse(readFileSync(path, 'utf8')));
        if (!parsed.success) { unlinkSync(path); continue; }
        const { record, cwd, dir, dirUnknown, remote } = parsed.data;
        if (record.kind === 'stop') { unlinkSync(path); continue; }
        const folderLinkId = record.at >= (routes.removedAt ?? 0) && resolveFolder(routes.folders, cwd, record.at);
        if (!folderLinkId) { unlinkSync(path); continue; }
        try {
          const capture = enrich(record, cwd, { dir, dirUnknown, remote });
          const sent = await deliver((attempt) => post(url, '/ingest', token, { folderLinkId, folderRevision: routes.revision, capture: attempt }), capture);
          if (sent === 'done') { unlinkSync(path); continue; }
          if (sent === 'revoked') return;
        } catch { /* Keep the queue for a later attempt. */ }
        retry = true;
        break;
      }
      if (retry) await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
    }
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

async function main() {
  const [task, ...args] = process.argv.slice(2);
  if (task === 'capture') return capture();
  if (task === 'flush') return flush();
  if (task === 'init') return init(args);
  if (task === 'repair') return repair();
  if (task === 'status') {
    if (!existsSync(configFile)) { console.log('Reno is not linked.'); return; }
    const result = await post(config().url, '/machine/status', tokenStore.get());
    console.log(result.ok ? 'Reno is linked. Queued events will retry.' : 'This device’s link was revoked.');
    if (result.ok) {
      const { hookProfiles } = config();
      for (const path of hookProfiles) console.log(`Claude settings: ${path}`);
      kick();
    }
    return;
  }
  if (task === 'logout') {
    if (!existsSync(configFile)) { console.log('Reno is not linked.'); return; }
    const current = config();
    await post(current.url, '/machine/logout', tokenStore.get());
    const paths = [...new Set([...current.hookProfiles, ...configuredClaudeProfiles()])];
    updateHooks(paths, false, current.hookCommand);
    updateCursorHooks(false);
    updateCodexHooks(false);
    tokenStore.remove();
    unlinkSync(configFile);
    for (const file of readdirSync(queue).filter((name) => queueFile.test(name))) unlinkSync(join(queue, file));
    console.log('Reno is unlinked.');
    return;
  }
  console.log('Usage: agent-review init | repair | status | logout');
}

await main().catch((error: unknown) => {
  if (['capture', 'flush'].includes(process.argv[2] ?? '')) return;
  console.error(redact(error instanceof Error ? error.message : 'Reno command failed.'));
  process.exitCode = 1;
});
