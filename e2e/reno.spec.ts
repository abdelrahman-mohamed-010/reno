import { test, expect, type Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

async function register(page: Page) {
  const email = `reno-e2e-${randomUUID()}@example.com`;
  const password = `test-pass-${randomUUID()}`;
  await page.getByRole('link', { name: 'Create an account' }).click();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.locator('#auth-password').fill(password);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  return { email, password };
}

async function openSettingsSection(page: Page, name: string) {
  const settings = page.getByRole('button', { name: 'Settings', exact: true });
  if (await settings.getAttribute('aria-expanded') !== 'true') await settings.click();
  await page.getByRole('group', { name: 'Settings pages' }).getByRole('link', { name, exact: true }).click();
}

/** Opens the list's filter panel (the filter icon in its header) on one filter. */
async function openFilter(page: Page, name: string) {
  await page.getByRole('button', { name: /^(Filter|Filters, \d+ on)$/ }).click();
  await page.getByRole('dialog', { name: 'Filters' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
}

async function selectOption(page: Page, label: string, option: string) {
  const control = page.getByRole('combobox', { name: label, exact: true });
  await control.click();
  await page.getByRole('option', { name: option, exact: true }).click();
  await expect(control).toHaveText(option);
}

test('protects web routes and persists an account across browsers', async ({ page, browser }) => {
  await page.goto('/settings/notifications');
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole('heading', { name: 'Sign in to Reno' })).toBeVisible();
  const account = await register(page);
  // Notification settings became workflows: the old page leads to Settings → Automation, with quiet hours.
  await expect(page).toHaveURL(/\/workflows\/settings$/);
  await expect(page.getByRole('heading', { name: 'Automation', exact: true })).toBeVisible();
  const quietHours = page.getByRole('switch', { name: 'Quiet hours' });
  await expect(quietHours).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByLabel('Start', { exact: true })).toHaveCount(0);
  await quietHours.click();
  await expect(quietHours).toHaveAttribute('aria-checked', 'true');
  await page.getByLabel('Start', { exact: true }).fill('21:00');
  await page.getByRole('button', { name: 'Save quiet hours' }).click();
  await expect(page.getByText(/21:00–08:00/)).toBeVisible();
  await quietHours.click();
  await expect(quietHours).toHaveAttribute('aria-checked', 'false');
  await openSettingsSection(page, 'Capture and claims');
  await expect(page.getByRole('combobox', { name: 'GitHub comment' })).toHaveText('Record');
  await selectOption(page, 'GitHub comment', 'Skip');
  await expect(page.getByRole('combobox', { name: 'Branch pushed', exact: true })).toHaveText('Record');
  await selectOption(page, 'Branch force-pushed', 'Record + needs attention');
  await page.getByRole('link', { name: 'Workflows', exact: true }).click();
  const accountMenu = page.getByRole('button', { name: 'Account menu' });
  await accountMenu.click();
  await expect(page.getByText(account.email, { exact: true })).toBeVisible();
  await expect(page.getByRole('menuitemcheckbox', { name: 'Dark mode' })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Account settings', exact: true }).click();
  const accountDialog = page.getByRole('dialog', { name: 'Account settings' });
  await expect(accountDialog.getByText(account.email, { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/workflows$/);
  await accountDialog.getByRole('button', { name: 'Delete my data' }).click();
  await page.getByRole('alertdialog', { name: 'Delete my data' }).getByRole('button', { name: 'Cancel' }).click();
  await expect(accountDialog).toBeVisible();
  await accountDialog.getByRole('button', { name: 'Close settings' }).click();
  await expect(accountDialog).toHaveCount(0);
  await expect(accountMenu).toBeFocused();
  const themeToggle = page.locator('.sidebarActions').getByRole('button', { name: 'Dark mode' });
  await themeToggle.click();
  await expect(themeToggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in$/);

  const context = await browser.newContext();
  try {
    const returning = await context.newPage();
    await returning.goto(new URL('/settings/notifications', page.url()).href);
    await returning.getByLabel('Email', { exact: true }).fill(account.email);
    await returning.locator('#auth-password').fill('wrong-password-on-purpose');
    await returning.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(returning.getByRole('alert')).toContainText('Couldn’t sign in');
    await expect(returning).toHaveURL(/\/sign-in$/);
    await returning.locator('#auth-password').fill(account.password);
    await returning.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(returning).toHaveURL(/\/workflows\/settings$/);
    const savedQuietHours = returning.getByRole('switch', { name: 'Quiet hours' });
    await expect(savedQuietHours).toHaveAttribute('aria-checked', 'false');
    await savedQuietHours.click();
    await expect(returning.getByLabel('Start', { exact: true })).toHaveValue('21:00');
    await expect(returning.getByLabel('End', { exact: true })).toHaveValue('08:00');
    await openSettingsSection(returning, 'Capture and claims');
    await expect(returning.getByRole('combobox', { name: 'GitHub comment' })).toHaveText('Skip');
    await expect(returning.getByRole('combobox', { name: 'Branch force-pushed' })).toHaveText('Record + needs attention');
    await returning.getByRole('link', { name: 'Workflows', exact: true }).click();
    await returning.getByRole('button', { name: 'Account menu' }).click();
    await returning.getByRole('menuitem', { name: 'Sign out' }).click();
    await register(returning);
    await expect(returning.getByText(account.email, { exact: true })).toHaveCount(0);
    await openSettingsSection(returning, 'Capture and claims');
    await expect(returning.getByRole('combobox', { name: 'GitHub comment' })).toHaveText('Record');
  } finally {
    await context.close();
  }
});

test('mobile live workspace and integration setup fit at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await register(page);
  await page.getByRole('link', { name: 'Open inbox' }).click();
  await expect(page.getByRole('heading', { name: 'Needs attention' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Nothing needs you' })).toBeVisible();
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(page.getByRole('link', { name: /^No agent linked/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Dark mode' })).toBeVisible();
  const navigation = page.getByRole('navigation', { name: 'Workspace' });
  await expect(navigation).toHaveCSS('scrollbar-width', 'none');
  await expect(navigation).toHaveCSS('overflow-y', 'auto');
  const switcher = page.getByRole('button', { name: 'Switch workspace, Personal' });
  await switcher.press('Enter');
  await expect(page.getByRole('menuitemradio', { name: 'Personal' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('menuitem', { name: 'New workspace' }).press('Enter');
  await expect(page.getByLabel('Workspace name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(switcher).toBeFocused();
  await openSettingsSection(page, 'Integrations');
  await expect(page.getByRole('heading', { name: 'Integrations' })).toBeVisible();
  const githubRow = page.getByRole('button', { name: /^GitHub / });
  await expect(githubRow.locator('img')).toHaveJSProperty('complete', true);
  await expect(githubRow.locator('.integrationLogo')).toHaveCSS('border-width', '0px');
  await githubRow.click();
  const githubDialog = page.getByRole('dialog', { name: 'GitHub' });
  await expect(githubDialog).toBeVisible();
  const tokenOption = githubDialog.getByRole('button', { name: 'Use a personal access token instead' });
  if (await tokenOption.isVisible() && await tokenOption.getAttribute('aria-expanded') === 'false') await tokenOption.click();
  await expect(githubDialog.getByLabel('Personal access token')).toBeEditable();
  await githubDialog.getByRole('link', { name: 'Read the setup guide' }).click();
  await expect(githubDialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/docs\/github$/);
  await expect(page.getByRole('link', { name: 'Create a fine-grained GitHub token' })).toHaveAttribute('href', /github\.com\/settings\/personal-access-tokens\/new/);
  await page.getByRole('button', { name: 'Browse docs', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Link agents', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Link Claude Code, Cursor or Codex CLI', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Browse docs', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Workspaces and folders', exact: true })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Slack', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Permissions by destination' })).toBeVisible();
  await expect(page.getByText('users:read.email', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Open Integrations', exact: true }).click();
  await page.getByRole('button', { name: /^Slack / }).click();
  const slackDialog = page.getByRole('dialog', { name: 'Slack' });
  await expect(slackDialog.getByLabel('Slack access token')).toBeEditable();
  await expect(slackDialog.getByLabel('Slack access token')).toHaveAccessibleDescription('Use the Bot token that starts with xoxb-.');
  await expect(slackDialog.getByText('users:read.email', { exact: true })).toHaveCount(0);
  await expect(slackDialog.getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Email / }).click();
  const emailDialog = page.getByRole('dialog', { name: 'Email' });
  await emailDialog.getByLabel('Resend API key').fill('re_e2e_fixture_key');
  await emailDialog.getByLabel('Sender').fill('not an address');
  await emailDialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByText('Enter a sender such as reno@acme.dev or Reno <reno@acme.dev>.')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Sentry / }).click();
  const sentryDialog = page.getByRole('dialog', { name: 'Sentry' });
  await expect(sentryDialog.getByLabel('Sentry access token')).toBeEditable();
  await expect(sentryDialog.getByLabel('Organization slug')).toBeEditable();
  const region = sentryDialog.getByRole('combobox', { name: 'Sentry data region' });
  await sentryDialog.getByText('Data region', { exact: true }).click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.getByRole('option', { name: 'European Union' }).click();
  await expect(region).toHaveText('European Union');
  await sentryDialog.getByRole('link', { name: 'Read the setup guide' }).click();
  await expect(page.getByRole('heading', { name: 'Find your organization slug' })).toBeVisible();
  await expect(page.getByText('acme-team', { exact: true })).toBeVisible();
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(390);
});

test('updates a workspace profile from the expandable Settings menu', async ({ page }) => {
  await page.goto('/settings');
  await register(page);
  const sidebar = page.getByRole('complementary', { name: 'Main navigation' });
  const settings = sidebar.getByRole('button', { name: 'Settings', exact: true });
  const settingsPages = sidebar.getByRole('group', { name: 'Settings pages' });
  await expect(settings).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('link', { name: 'Needs attention' })).toBeVisible();
  await expect(settingsPages.getByRole('link', { name: 'Workspace profile' })).toHaveAttribute('aria-current', 'page');
  await expect(settingsPages.getByRole('link', { name: 'Account', exact: true })).toHaveCount(0);
  await settings.press('Space');
  await expect(settings).toHaveAttribute('aria-expanded', 'false');
  await expect(settingsPages).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Workspace profile' })).toBeVisible();
  await settings.press('Space');
  await expect(settingsPages).toBeVisible();
  await expect(settingsPages).toHaveCSS('animation-name', 'expand-settings');
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 10;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Test image could not be prepared');
    ctx.fillStyle = '#4555ce';
    ctx.fillRect(0, 0, 10, 10);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.getByText('Workspace name', { exact: true }).click();
  await expect(page.getByLabel('Workspace name')).toBeFocused();
  await page.getByLabel('Workspace name').fill('Sample Profile');
  await page.getByTestId('workspace-logo-file').setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') });
  await page.getByRole('button', { name: 'Save profile' }).click();
  const trigger = page.getByRole('button', { name: 'Switch workspace, Sample Profile' });
  await expect(trigger.locator('img')).toHaveJSProperty('complete', true);
  await page.reload();
  await expect(page.getByLabel('Workspace name')).toHaveValue('Sample Profile');
  await expect(trigger.locator('img')).toHaveAttribute('src', /^data:image\/png/);
  await page.getByRole('button', { name: 'Remove logo' }).click();
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(trigger.locator('img')).toHaveCount(0);
  await expect(trigger.getByText('S', { exact: true })).toBeVisible();
  // Personal can't be deleted; a workspace you created can, and you land back in Personal.
  await expect(page.getByRole('button', { name: 'Delete workspace' })).toHaveCount(0);
  await trigger.click();
  await page.getByRole('menuitem', { name: 'New workspace' }).click();
  await page.getByRole('dialog').getByLabel('Workspace name').fill('Sample Delete');
  await page.getByRole('button', { name: 'Create workspace' }).click();
  await expect(page.getByRole('button', { name: 'Switch workspace, Sample Delete' })).toBeVisible();
  await settingsPages.getByRole('link', { name: 'Workspace profile' }).click();
  await page.getByRole('button', { name: 'Delete workspace' }).click();
  await page.getByRole('alertdialog', { name: 'Delete workspace' }).getByRole('button', { name: 'Delete workspace' }).click();
  await expect(trigger).toBeVisible();
  await expect(page.getByText('Sample Delete deleted')).toBeVisible();
  await trigger.click();
  await expect(page.getByRole('menuitemradio', { name: 'Sample Delete' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.goto('/rules');
  await expect(page).toHaveURL(/\/settings\/rules$/);
  await page.getByRole('link', { name: 'Needs attention' }).click();
  await expect(page.getByRole('heading', { name: 'Needs attention' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^No agent linked/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
  await expect(sidebar.getByRole('link', { name: 'Sessions', exact: true })).toHaveCount(0);
  const inbox = page.getByRole('region', { name: 'Needs attention' });
  const divider = page.getByRole('separator', { name: 'Resize action list and detail' });
  const initialInboxWidth = (await inbox.boundingBox())!.width;
  const dividerBounds = (await divider.boundingBox())!;
  const headerBorder = await inbox.locator('.inboxBar').evaluate((header) => getComputedStyle(header).borderBottom);
  await expect(divider).toHaveCSS('border-inline-start', headerBorder);
  expect(dividerBounds.width).toBe(1);
  const x = dividerBounds.x + dividerBounds.width / 2;
  const y = dividerBounds.y + dividerBounds.height / 2;
  await page.mouse.move(x, y);
  await expect(divider).toHaveCSS('border-inline-start-color', 'rgb(47, 69, 232)');
  await page.mouse.down();
  await page.mouse.move(x + 65, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await inbox.boundingBox())!.width).toBeGreaterThan(initialInboxWidth + 30);

  await expect(page.getByRole('separator', { name: 'Resize sidebar' })).toHaveCount(0);
  await expect(sidebar).toBeVisible();
});

test('installs with npx across Claude profiles and routes activity to the right workspace', async ({ page }) => {
  test.skip(process.platform !== 'win32', 'This exercises Windows DPAPI and the real collector.');
  test.setTimeout(90_000);
  const sandbox = mkdtempSync(join(tmpdir(), 'reno-e2e-'));
  const settings = join(sandbox, '.claude');
  const cursorProfile = join(sandbox, 'Cursor Claude');
  const roaming = join(sandbox, 'AppData', 'Roaming');
  const editorSettings = join(roaming, 'Cursor', 'User', 'settings.json');
  const collector = join(sandbox, 'collector');
  const settingsFile = join(settings, 'settings.json');
  const cursorSettings = join(cursorProfile, 'settings.json');
  const firstRoot = join(sandbox, 'Alpha workspace');
  const firstFolder = join(firstRoot, 'Project Alpha');
  const editFolder = join(firstRoot, 'Comment edits');
  const secondFolder = join(sandbox, 'Project Beta');
  const unmatched = join(sandbox, 'Unlinked project');
  const transferFolder = join(sandbox, 'Transfer folder');
  mkdirSync(settings);
  mkdirSync(cursorProfile);
  mkdirSync(firstFolder, { recursive: true });
  mkdirSync(editFolder);
  mkdirSync(secondFolder);
  mkdirSync(unmatched);
  mkdirSync(transferFolder);
  mkdirSync(dirname(editorSettings), { recursive: true });
  writeFileSync(editorSettings, `// Cursor's user settings\n${JSON.stringify({ 'claudeCode.environmentVariables': [
    { name: 'CLAUDE_CONFIG_DIR', value: cursorProfile },
  ]}, null, 2)}`);
  writeFileSync(cursorSettings, '// Keep this Cursor setting\n{"theme":"light"}\n');
  writeFileSync(settingsFile, JSON.stringify({ theme: 'dark', hooks: { PostToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'existing hook' }] }] } }));
  const cursorHooks = join(sandbox, '.cursor', 'hooks.json');
  mkdirSync(dirname(cursorHooks));
  writeFileSync(cursorHooks, JSON.stringify({ version: 1, hooks: { afterFileEdit: [{ command: './format.sh' }] } }));
  // Codex, with a hook of the person's own that must stay.
  const codexHooks = join(sandbox, '.codex', 'hooks.json');
  mkdirSync(dirname(codexHooks));
  writeFileSync(codexHooks, JSON.stringify({ hooks: { PostToolUse: [{ matcher: '^apply_patch$', hooks: [{ type: 'command', command: 'lint.cmd' }] }] } }));
  const installed = join(collector, 'agent-review.mjs');
  const env = {
    ...process.env, USERPROFILE: sandbox, HOME: sandbox, APPDATA: roaming, CLAUDE_CONFIG_DIR: '',
    RENO_COLLECTOR_HOME: collector, npm_config_cache: join(sandbox, 'npm-cache'), npm_config_audit: 'false',
  };
  function run(program: string, args: string[], input?: unknown, overrides?: NodeJS.ProcessEnv, verbatim = false): Promise<string> {
    return new Promise((done, reject) => {
      const child = spawn(program, args, { env: { ...env, ...overrides }, cwd: sandbox, windowsHide: true, windowsVerbatimArguments: verbatim });
      let result = '';
      child.stdout.on('data', (chunk) => { result += chunk; });
      child.stderr.on('data', (chunk) => { result += chunk; });
      child.stdin.end(input ? JSON.stringify(input) : undefined);
      child.once('error', reject);
      child.once('exit', (code) => code === 0 ? done(result) : reject(new Error(result)));
    });
  }
  const cli = (args: string[], input?: unknown) => run(process.execPath, [installed, ...args], input);
  async function setupCommand() {
    await page.getByRole('button', { name: 'Copy setup command' }).click();
    await expect(page.locator('.command')).toContainText('npx --yes --package=');
    const value = await page.locator('.command').textContent();
    if (!value) throw new Error('Reno did not generate a setup command');
    return value;
  }
  async function linkWorkspace(name: string, path: string) {
    await page.getByRole('button', { name: /Switch workspace,/ }).click();
    await page.getByRole('menuitem', { name: 'New workspace' }).click();
    await page.getByLabel('Workspace name').fill(name);
    await page.getByRole('button', { name: 'Create workspace' }).click();
    await expect(page).toHaveURL(/\/settings\?workspace=/);
    await expect(page.getByRole('button', { name: `Switch workspace, ${name}` })).toBeVisible();
    await page.getByRole('link', { name: 'Link agents' }).click();
    await expect(page.getByRole('heading', { name: '1 device linked to your account' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Linked devices' }).getByRole('listitem')).toHaveCount(1);
    await expect(page.getByRole('heading', { name: `Link a folder in ${name}` })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy setup command' })).toHaveCount(0);
    // The folder is linked right here, in the same dialog as Settings → Devices.
    await page.getByRole('button', { name: 'Link a folder' }).click();
    const dialog = page.getByRole('dialog', { name: 'Link folder' });
    await expect(dialog.getByRole('combobox', { name: 'Device' })).toBeVisible();
    await dialog.getByLabel('Folder path').fill(`"${path}"`);
    await dialog.getByRole('button', { name: 'Link folder' }).click();
    await expect(page.getByText(path, { exact: true })).toBeVisible();
    await expect(page.getByText('Waiting for device', { exact: true })).toBeVisible();
  }
  async function switchWorkspace(name: string) {
    await page.getByRole('button', { name: /Switch workspace,/ }).click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
    await expect(page.getByRole('button', { name: `Switch workspace, ${name}` })).toBeVisible();
  }
  try {
    const profile = await run(process.execPath, ['-p', 'require("node:os").homedir()']);
    expect(resolve(profile.trim())).toBe(resolve(sandbox));
    await page.goto('/');
    await register(page);
    const setup = await setupCommand();
    const installedReport = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', setup]);
    expect(installedReport).toMatch(/Claude Code: hooks installed in 2 settings file\(s\)\.\r?\nCursor: hooks installed/);
    expect(installedReport).toMatch(/Codex CLI: hooks added to ~\/\.codex\/hooks\.json\. Approve them once: run \/hooks in Codex CLI\./);
    // Cursor's own hooks sit next to the user's, and only run for shell and MCP calls.
    const cursorConfig = JSON.parse(readFileSync(cursorHooks, 'utf8'));
    expect(cursorConfig.version).toBe(1);
    expect(cursorConfig.hooks.afterFileEdit).toEqual([{ command: './format.sh' }]);
    expect(cursorConfig.hooks.postToolUse).toEqual([{ command: expect.stringMatching(/ --cursor$/), timeout: 10, matcher: '^Shell$' }]);
    expect(Object.keys(cursorConfig.hooks).sort()).toEqual(['afterFileEdit', 'afterMCPExecution', 'postToolUse', 'postToolUseFailure', 'sessionEnd', 'sessionStart']);
    const cursorCommand: string = cursorConfig.hooks.afterMCPExecution[0].command;
    expect(cursorCommand).toContain(installed);
    // Codex's hooks sit next to the person's own, run in the background, and only for shell and MCP calls.
    const codexConfig = JSON.parse(readFileSync(codexHooks, 'utf8'));
    expect(codexConfig.hooks.PostToolUse[0]).toEqual({ matcher: '^apply_patch$', hooks: [{ type: 'command', command: 'lint.cmd' }] });
    expect(codexConfig.hooks.PostToolUse[1]).toEqual({ matcher: 'Bash|mcp__.*', hooks: [{ type: 'command', command: expect.stringMatching(/ --codex$/),
      timeout: 10, async: true, statusMessage: 'Recording for Reno' }] });
    expect(codexConfig.hooks.SessionEnd[0].hooks[0]).toMatchObject({ timeout: 5 });
    expect(codexConfig.hooks.SessionEnd[0].hooks[0].async).toBeUndefined();
    const codexCommand: string = codexConfig.hooks.PostToolUse[1].hooks[0].command;
    expect(codexCommand).toContain(installed);
    await expect(page.getByRole('heading', { name: '1 device linked to your account' })).toBeVisible();
    await expect(page.locator('.collectorCard')).toHaveCount(0);
    expect(readFileSync(settingsFile, 'utf8')).toContain('existing hook');
    expect(readFileSync(cursorSettings, 'utf8')).toContain('Keep this Cursor setting');
    expect(readFileSync(cursorSettings, 'utf8')).toContain(installed.replaceAll('\\', '\\\\'));
    expect(existsSync(installed)).toBe(true);
    const broken = JSON.parse(readFileSync(settingsFile, 'utf8'));
    broken.hooks.Stop = [{ hooks: [broken.hooks.SessionStart[0].hooks[0], { type: 'command', command: 'unrelated stop hook' }] }];
    const legacyCommand = `"${process.execPath}" "${join(sandbox, 'Old Download', 'agent-review.mjs')}" capture`;
    broken.hooks.SessionStart = [{ hooks: [{ type: 'command', command: legacyCommand, async: true, timeout: 10 }] }];
    writeFileSync(settingsFile, JSON.stringify(broken));
    await page.getByRole('button', { name: 'Add another device or update a collector' }).click();
    const relink = await setupCommand();
    expect(relink).not.toBe(setup);
    await expect(run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', relink])).resolves.toContain('existing device link is active');
    const repaired = JSON.parse(readFileSync(settingsFile, 'utf8')).hooks;
    expect(repaired.Stop).toEqual([{ hooks: [{ type: 'command', command: 'unrelated stop hook' }] }]);
    const hook = repaired.SessionStart[0].hooks[0];
    expect(hook.shell).toBe('powershell');
    expect(hook.command).toContain(installed);
    await linkWorkspace('Sample Alpha', firstRoot);
    await linkWorkspace('Sample Beta', secondFolder);
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', hook.command], {
      hook_event_name: 'SessionStart', session_id: 'e2e-session', cwd: firstFolder,
    }, { CLAUDE_CONFIG_DIR: cursorProfile, RENO_COLLECTOR_HOME: '' });
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', hook.command], {
      hook_event_name: 'SessionStart', session_id: 'e2e-session', cwd: secondFolder,
    });
    await cli(['capture'], { hook_event_name: 'SessionStart', session_id: 'e2e-unlinked', cwd: unmatched });
    await cli(['capture'], { hook_event_name: 'PostToolUse', session_id: 'e2e-session', cwd: firstFolder, tool_name: 'Read', tool_use_id: 'file', tool_input: { file_path: '/private/example.txt' } });
    const payload = {
      hook_event_name: 'PostToolUse', session_id: 'e2e-session', cwd: firstFolder, tool_name: 'mcp__slack__post_message', tool_use_id: 'message',
      tool_input: { channel: '#reno-test', text: 'The weekly note is ready.' }, tool_response: { ok: true, channel: 'C012345', ts: '12345678.000001' },
    };
    await expect(page.getByText('Linked', { exact: true })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('link', { name: 'Link agents' }).click();
    await expect(page.getByRole('heading', { name: 'Folders linked in Sample Beta' })).toBeVisible();
    await page.getByRole('link', { name: 'All actions' }).click();
    await openFilter(page, 'Session');
    await expect(page.getByRole('checkbox', { name: /Project Beta/ })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /Project Alpha|Unlinked project/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Done' }).click();
    await switchWorkspace('Personal');
    await openFilter(page, 'Session');
    await expect(page.getByText('No sessions yet', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Done' }).click();
    await switchWorkspace('Sample Alpha');
    await page.getByRole('link', { name: 'All actions' }).click();
    await expect(page.getByRole('heading', { name: 'No actions yet' })).toBeVisible();
    await cli(['capture'], payload);
    await cli(['capture'], payload);
    await expect(page.getByRole('heading', { name: 'Sent a message in #reno-test' })).toBeVisible({ timeout: 15_000 });
    // Rows are looked up in the list: the open item's session timeline names the same actions as buttons.
    const actionList = page.getByRole('region', { name: 'All actions', exact: true });
    await expect(actionList.getByRole('button', { name: /Sent a message in #reno-test/ })).toHaveCount(1);
    await expect(page.getByText('/private/example.txt')).toHaveCount(0);
    // Cursor's agent: its own hook records the call. The same call arriving through the imported Claude hook is ignored.
    // It reuses the test's session ID so the session filters checked below still see one Project Alpha session.
    const cursorCall = { hook_event_name: 'afterMCPExecution', conversation_id: 'e2e-session', generation_id: 'g1', cursor_version: '3.1.0',
      workspace_roots: [firstFolder], tool_name: 'slack_send_message', mcp_server_name: 'Slack',
      tool_input: JSON.stringify({ channel: '#cursor-test', text: 'Sent from Cursor.' }), result_json: JSON.stringify({ ok: true, channel: 'C012345', ts: '12345678.000002' }) };
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', hook.command], cursorCall);
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cursorCommand], cursorCall);
    await expect(actionList.getByRole('button', { name: /Sent a message in #cursor-test/ })).toHaveCount(1, { timeout: 15_000 });
    await actionList.getByRole('button', { name: /Sent a message in #cursor-test/ }).click();
    await expect(page.getByRole('region', { name: 'Review detail' }).getByText('Cursor', { exact: true }).first()).toBeVisible();
    // Both actions landed in this workspace: once the list has them all, its heading says how many there are.
    await expect(actionList.getByRole('heading', { name: 'All actions 2', exact: true })).toBeVisible();
    // Expanding the review hides the sidebar and keeps the action list.
    await page.getByRole('button', { name: 'Expand review', exact: true }).click();
    await expect(page.getByRole('complementary', { name: 'Main navigation' })).toBeHidden();
    await expect(page.getByRole('region', { name: 'All actions', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'More action options' }).click();
    await expect(page.getByRole('menuitem', { name: 'Copy prompt', exact: true })).toBeEnabled();
    await expect(page.getByRole('menuitem', { name: 'Copy review link' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Copy captured text' })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Show sidebar' }).click();
    await expect(page.getByRole('complementary', { name: 'Main navigation' })).toBeVisible();
    // Opening an item marks it reviewed after a moment, like reading an email; the menu takes the mark off again.
    await page.getByRole('button', { name: 'More action options' }).click();
    await page.getByRole('menuitem', { name: /Mark as not reviewed/ }).click();
    await page.getByRole('button', { name: 'More action options' }).click();
    await expect(page.getByRole('menuitem', { name: /^Mark reviewed/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await openFilter(page, 'Agent');
    await page.getByRole('button', { name: 'Cursor', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/agent=cursor/);
    await expect(actionList.getByRole('button', { name: /Sent a message in #reno-test/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Remove the Agent filter' }).click();
    await expect(actionList.getByRole('button', { name: /Sent a message in #reno-test/ })).toBeVisible();
    // Codex: its hook runs the way Codex runs it on Windows, with cmd.exe /C and the command in quotes.
    const codexCall = { hook_event_name: 'PostToolUse', session_id: 'e2e-session', cwd: firstFolder, turn_id: 'turn-1', model: 'gpt-5-codex',
      permission_mode: 'default', transcript_path: null, tool_name: 'mcp__slack__slack_send_message', tool_use_id: 'codex-call-1',
      tool_input: { channel: '#codex-test', message: 'Sent from Codex.' },
      tool_response: { content: [{ type: 'text', text: JSON.stringify({ ok: true, channel: 'C012345', ts: '12345678.000003' }) }] } };
    await run('cmd.exe', ['/C', `"${codexCommand}"`], codexCall, undefined, true);
    await expect(actionList.getByRole('button', { name: /Sent a message in #codex-test/ })).toHaveCount(1, { timeout: 15_000 });
    await actionList.getByRole('button', { name: /Sent a message in #codex-test/ }).click();
    await expect(page.getByRole('region', { name: 'Review detail' }).getByText('Codex CLI', { exact: true }).first()).toBeVisible();
    // Link agents shows Codex recording, from its last action.
    await page.getByRole('link', { name: 'Link agents' }).click();
    await expect(page.getByRole('list', { name: 'Agents' }).getByRole('listitem').filter({ hasText: 'Codex CLI' })).toContainText('Last action');
    await page.getByRole('link', { name: 'All actions' }).click();
    const githubCommentUrl = 'https://github.com/example/fixture/pull/12#issuecomment-4100';
    const linearCommentUrl = 'https://linear.app/example/issue/DEMO-42/fixture#comment-bab2bab2';
    const comment = { hook_event_name: 'PostToolUse', session_id: 'e2e-session', cwd: firstFolder, tool_name: 'PowerShell',
      tool_use_id: 'first-comment', tool_input: { command: "gh pr comment 12 --body 'Fixture GitHub comment'" },
      tool_response: { stdout: githubCommentUrl } };
    await cli(['capture'], comment);
    const githubRow = actionList.getByRole('button', { name: /Commented on a pull request/ });
    await expect(githubRow).toHaveCount(1);
    await githubRow.click();
    await expect(page.getByRole('heading', { name: 'As sent' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Review detail' }).getByText('Fixture GitHub comment', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open comment in GitHub' }).first()).toHaveAttribute('href', githubCommentUrl);
    const githubReview = page.url();
    await cli(['capture'], { ...comment, cwd: editFolder, session_id: 'edit-only-session', tool_use_id: 'edit-comment',
      tool_input: { command: "gh api repos/example/fixture/issues/comments/4100 --method PATCH -f body='Updated GitHub comment'" },
      tool_response: { stdout: JSON.stringify({ id: 4100, html_url: githubCommentUrl, body: 'Updated GitHub comment' }) },
    });
    const reviewDetail = page.getByRole('region', { name: 'Review detail' });
    await expect(reviewDetail.getByText('Updated GitHub comment', { exact: true })).toBeVisible();
    await expect(reviewDetail.getByText('Edited by agent', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(githubReview);
    await expect(actionList.getByRole('button', { name: /Edited a comment/ })).toHaveCount(0);
    await cli(['capture'], {
      ...comment, tool_use_id: 'linear-comment', tool_name: 'mcp__linear__create_comment',
      tool_input: { issueId: 'DEMO-42', body: 'Fixture Linear comment' },
      tool_response: { comment: { body: 'Fixture Linear comment', url: linearCommentUrl, user: { name: 'Fixture User' } } },
    });
    await actionList.getByRole('button', { name: /Commented on an issue/ }).click();
    await expect(page.getByRole('region', { name: 'Review detail' }).getByText('Fixture User', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open comment in Linear' }).first()).toHaveAttribute('href', linearCommentUrl);
    const sentryIssueUrl = 'https://fixture-sentry.sentry.io/issues/247/';
    await cli(['capture'], { ...comment, tool_use_id: 'sentry-resolve', tool_name: 'mcp__sentry__execute_sentry_tool',
      tool_input: { name: 'update_issue', arguments: { issueUrl: sentryIssueUrl, status: 'resolved' } },
      tool_response: { structuredContent: { updated: true, changes: { status: { to: 'resolved' } } } },
    });
    const sentryRow = actionList.getByRole('button', { name: /Resolved a Sentry issue/ });
    await expect(sentryRow).toHaveCount(1);
    await sentryRow.click();
    await expect(page.getByRole('heading', { name: 'Sentry check' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Connect Sentry' })).toHaveAttribute('href', /\/settings\/integrations\?workspace=/);
    await expect(page.getByRole('link', { name: 'Open issue in Sentry' }).first()).toHaveAttribute('href', sentryIssueUrl);
    await openFilter(page, 'App');
    await page.getByRole('checkbox', { name: 'GitHub', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Linear', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Filters, 1 on' })).toBeVisible();
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(actionList.getByRole('button', { name: /Commented on a pull request/ })).toBeVisible();
    await expect(actionList.getByRole('button', { name: /Commented on an issue/ })).toBeVisible();
    await expect(actionList.getByRole('button', { name: /Resolved a Sentry issue/ })).toHaveCount(0);
    await page.getByRole('group', { name: 'Filters on' }).getByRole('button', { name: 'Clear', exact: true }).click();
    await cli(['capture'], { ...payload, session_id: 'another-session', cwd: firstRoot, tool_use_id: 'second-message',
      tool_input: { channel: '#second-session', text: 'A second fixture session.' } });
    await openFilter(page, 'Session');
    await page.getByRole('textbox', { name: 'Search sessions' }).fill('Project Alpha');
    const alphaSession = page.getByRole('checkbox', { name: /Project Alpha/ });
    await alphaSession.click();
    await expect(alphaSession).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('textbox', { name: 'Search sessions' }).fill('Alpha workspace');
    await page.getByRole('checkbox', { name: /Alpha workspace/ }).click();
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('button', { name: 'Remove the session filter' })).toContainText('+1');
    await expect(actionList.getByRole('button', { name: /Sent a message in #second-session/ })).toBeVisible();
    await page.getByRole('group', { name: 'Filters on' }).getByRole('button', { name: 'Clear', exact: true }).click();
    await openSettingsSection(page, 'Capture and claims');
    await selectOption(page, 'GitHub comment', 'Skip');
    await cli(['capture'], { ...comment, tool_use_id: 'second-comment', tool_input: { command: 'gh pr comment 13' }, tool_response: undefined });
    await cli(['capture'], { ...comment, tool_use_id: 'branch-push', tool_input: { command: 'git push' }, tool_response: undefined });
    await page.getByRole('link', { name: 'All actions' }).click();
    await expect(actionList.getByRole('button', { name: /Pushed to GitHub/ })).toBeVisible();
    await expect(actionList.getByRole('button', { name: /Commented on a pull request/ })).toHaveCount(1);
    // One command, two writes: both reach Reno, not only the first.
    await cli(['capture'], { ...comment, tool_use_id: 'push-and-open',
      tool_input: { command: 'git push -u origin fixture-branch && gh pr create --repo example/fixture --title "Fixture change" --body "Adds the fixture."' },
      tool_response: { stdout: 'https://github.com/example/fixture/pull/14', stderr: 'To https://github.com/example/fixture.git\n * [new branch]      fixture-branch -> fixture-branch' } });
    await expect(actionList.getByRole('button', { name: /Opened pull request #14/ })).toHaveCount(1, { timeout: 15_000 });
    await expect(actionList.getByRole('button', { name: /Pushed fixture-branch to fixture/ })).toHaveCount(1);
    await cli(['capture'], {
      hook_event_name: 'PostToolUseFailure', session_id: 'e2e-session', cwd: firstFolder, tool_name: 'mcp__slack__post_message',
      tool_use_id: 'failed-message', tool_input: { channel: '#weekly-notes', text: 'Weekly notes.' }, error: 'not_in_channel',
    });
    await cli(['capture'], { hook_event_name: 'Stop', session_id: 'e2e-session', cwd: firstFolder, last_assistant_message: 'Posted the weekly notes in #weekly-notes.' });
    await cli(['capture'], { hook_event_name: 'SessionEnd', session_id: 'e2e-session', cwd: firstFolder });
    await actionList.getByRole('button', { name: /Tried to post in #weekly-notes/ }).click();
    const sessionLink = page.getByRole('region', { name: 'Review detail' }).locator('.sessionTag');
    const href = await sessionLink.getAttribute('href');
    const sessionId = new URL(href!, page.url()).searchParams.get('session');
    await sessionLink.click();
    await expect(page.getByRole('button', { name: 'Remove the session filter' })).toBeVisible();
    await expect(actionList.getByRole('button', { name: /Sent a message in #second-session/ })).toHaveCount(0);
    const workspace = new URL(page.url()).searchParams.get('workspace');
    await page.goto('/sessions/' + encodeURIComponent(sessionId!) + '?workspace=' + workspace);
    await expect(page).toHaveURL(/\/all\?session=/);
    await actionList.getByRole('button', { name: /Tried to post in #weekly-notes/ }).click();
    await expect(page.getByRole('heading', { name: 'Tried to post in #weekly-notes' })).toBeVisible();
    // Opened before, so it's reviewed: the record shows the tool's own error (What needs you shows it while unreviewed).
    await expect(page.getByRole('region', { name: 'Review detail' }).getByRole('heading', { name: 'Error' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'What it said about PRs and tickets' })).toHaveCount(0);
    await expect(page.getByText('not_in_channel', { exact: true }).first()).toBeVisible();
    await page.reload();
    // The tool, in words, with its raw name once, in Details.
    await page.getByRole('button', { name: 'Details', exact: true }).click();
    await expect(page.getByText('Slack (MCP)', { exact: true })).toBeVisible();
    await expect(page.getByText('mcp__slack__post_message', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Switch workspace, Sample Alpha' })).toBeVisible();
    await openSettingsSection(page, 'Devices');
    await expect(page.getByRole('heading', { name: 'Devices', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Unlink', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Unlink folder' }).getByRole('button', { name: 'Unlink folder' }).click();
    await expect(page.getByText(firstRoot, { exact: true })).toHaveCount(0);
    await page.getByRole('link', { name: 'All actions' }).click();
    await expect(actionList.getByRole('button', { name: /Tried to post in #weekly-notes/ })).toBeVisible();
    await switchWorkspace('Personal');
    await openSettingsSection(page, 'Devices');
    await page.getByRole('button', { name: 'Link folder', exact: true }).click();
    let folderDialog = page.getByRole('dialog', { name: 'Link folder' });
    await folderDialog.getByLabel('Folder path').fill(transferFolder);
    await folderDialog.getByRole('button', { name: 'Link folder' }).click();
    await expect(page.getByText(transferFolder, { exact: true })).toBeVisible();
    await switchWorkspace('Sample Beta');
    await page.getByRole('button', { name: 'Link folder', exact: true }).click();
    folderDialog = page.getByRole('dialog', { name: 'Link folder' });
    await folderDialog.getByLabel('Folder path').fill(`"${transferFolder}"`);
    await folderDialog.getByRole('button', { name: 'Link folder' }).click();
    await expect(folderDialog.getByText('Linked to Personal', { exact: true })).toBeVisible();
    await expect(folderDialog.getByRole('link', { name: 'Open linked workspace' })).toHaveAttribute('href', '/settings/devices');
    await folderDialog.getByRole('button', { name: 'Move to this workspace' }).click();
    await expect(page.getByText(transferFolder, { exact: true })).toBeVisible();
    await switchWorkspace('Personal');
    await expect(page.getByText(transferFolder, { exact: true })).toHaveCount(0);
    // A destructive change to a remote database lands in Needs attention, with its statement; a read isn't recorded.
    const supabase = { hook_event_name: 'PostToolUse', session_id: 'db-e2e-session', cwd: secondFolder, tool_name: 'mcp__supabase__execute_sql',
      tool_response: { content: [] } };
    await cli(['capture'], { ...supabase, tool_use_id: 'db-read', tool_input: { project_id: 'acme-fixture', query: 'select * from carts' } });
    await cli(['capture'], { ...supabase, tool_use_id: 'db-drop', tool_input: { project_id: 'acme-fixture', query: 'drop table carts' } });
    await switchWorkspace('Sample Beta');
    await page.getByRole('link', { name: /^Needs attention/ }).click();
    const dropped = page.getByRole('region', { name: 'Needs attention', exact: true }).getByRole('button', { name: /Dropped table carts/ });
    await expect(dropped).toHaveCount(1, { timeout: 15_000 });
    await expect(dropped.getByText('Deletes data', { exact: true })).toBeVisible();
    await dropped.click();
    await expect(page.getByRole('heading', { name: 'Statement' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Review detail' }).getByText('drop table carts', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /select \* from carts/ })).toHaveCount(0);
    await expect(cli(['logout'])).resolves.toContain('Reno is unlinked');
    await expect(page.getByRole('link', { name: /^No agent linked/ })).toBeVisible();
    expect(readFileSync(settingsFile, 'utf8')).toContain('existing hook');
    expect(readFileSync(settingsFile, 'utf8')).not.toContain('agent-review.mjs');
    expect(readFileSync(cursorSettings, 'utf8')).not.toContain('agent-review.mjs');
    // Logout removes Reno's Cursor hooks and keeps the user's own.
    expect(JSON.parse(readFileSync(cursorHooks, 'utf8'))).toEqual({ version: 1, hooks: { afterFileEdit: [{ command: './format.sh' }] } });
  } finally {
    const relativeSandbox = relative(resolve(tmpdir()), resolve(sandbox));
    if (relativeSandbox.startsWith('reno-e2e-') && !isAbsolute(relativeSandbox)) rmSync(sandbox, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

test('builds a workflow from a template, saves it, and sees it run on a captured action', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/workflows');
  await register(page);
  await expect(page).toHaveURL(/\/workflows$/);

  // A device and a linked folder, through the collector's own HTTP API.
  await page.getByRole('link', { name: 'Link agents' }).click();
  await page.getByRole('button', { name: 'Copy setup command' }).click();
  await expect(page.locator('.command')).toContainText('--code pair_');
  const command = await page.locator('.command').textContent() ?? '';
  const site = /--url (\S+)/.exec(command)?.[1] ?? '';
  const code = /--code (pair_[a-f0-9]{64})/.exec(command)?.[1] ?? '';
  const paired = await page.request.post(`${site}/pair`, { data: { code, label: 'Fixture laptop' } });
  expect(paired.ok()).toBe(true);
  const headers = { Authorization: `Bearer ${(await paired.json() as { token: string }).token}` };
  await openSettingsSection(page, 'Devices');
  await page.getByRole('button', { name: 'Link folder', exact: true }).click();
  const linkDialog = page.getByRole('dialog', { name: 'Link folder' });
  await linkDialog.getByLabel('Folder path').fill('/work/acme-web');
  await linkDialog.getByRole('button', { name: 'Link folder' }).click();
  await expect(page.getByText('/work/acme-web', { exact: true })).toBeVisible();
  const routes = await (await page.request.post(`${site}/machine/folders`, { headers, data: { checks: [] } })).json() as { revision: number; folders: { id: string }[] };
  const folder = routes.folders[0].id;
  const confirmed = await (await page.request.post(`${site}/machine/folders`, {
    headers, data: { revision: routes.revision, checks: [{ id: folder, status: 'linked' }] },
  })).json() as { revision: number };

  // Build it from a template. Slack isn't connected here, so the Slack step goes and the rest stays.
  await page.getByRole('link', { name: 'Templates', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Templates', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^Force push alert/ }).click();
  await expect(page).toHaveURL(/\/workflows\/[a-z0-9]+$/);
  const name = page.getByRole('textbox', { name: 'Workflow name' });
  await expect(name).toHaveValue('Force push alert');
  // Steps only: the template's note is on the canvas too.
  const steps = page.locator('.react-flow__node-step');
  await expect(steps).toHaveCount(3);
  await expect(page.locator('.react-flow__node-note')).toHaveCount(1);
  await expect(page.getByText('2 to fix')).toBeVisible();
  await steps.filter({ hasText: 'Send a Slack message' }).click();
  await expect(page.getByRole('complementary', { name: 'Send a Slack message settings' })).toBeVisible();
  await expect(page.getByText('Slack messages can’t be taken back')).toBeVisible();
  await page.getByRole('button', { name: 'Delete step' }).click();
  await expect(steps).toHaveCount(2);
  await page.keyboard.press('Control+z');
  await expect(steps).toHaveCount(3);
  await page.keyboard.press('Control+Shift+z');
  await expect(steps).toHaveCount(2);
  await expect(page.getByText(/to fix/)).toHaveCount(0);
  // The "+" at the end of the last step adds the next one, already connected; undo takes it away again.
  const connections = page.locator('.react-flow__edge');
  await expect(connections).toHaveCount(1);
  await page.getByRole('button', { name: 'Add a step after Mark item' }).click();
  const picker = page.getByRole('complementary', { name: 'Add a step' });
  await expect(picker.getByRole('heading', { name: 'Add the next step' })).toBeVisible();
  await picker.getByRole('button', { name: /^Wait/ }).click();
  await expect(steps).toHaveCount(3);
  await expect(connections).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Add a step after Mark item' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add a step after Wait' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect(steps).toHaveCount(2);
  await expect(connections).toHaveCount(1);
  // After marking the item, the run asks first.
  await page.getByRole('button', { name: 'Add a step after Mark item' }).click();
  await picker.getByRole('button', { name: /^Ask me first/ }).click();
  await expect(steps).toHaveCount(3);
  await expect(page.getByRole('button', { name: 'Add a step after Ask me first: Approved' })).toBeVisible();
  await page.keyboard.press('Escape');
  // Tidy up lines the steps up left to right, in one undo step.
  const askFirst = steps.filter({ hasText: 'Ask me first' });
  const placed = (await askFirst.boundingBox())!;
  await page.mouse.move(placed.x + placed.width / 2, placed.y + placed.height / 2);
  await page.mouse.down();
  await page.mouse.move(placed.x + placed.width / 2 - 120, placed.y + placed.height / 2 + 150, { steps: 10 });
  await page.mouse.up();
  const dragged = await askFirst.boundingBox();
  expect(Math.round(dragged!.y)).not.toBe(Math.round(placed.y));
  await page.getByRole('button', { name: 'Tidy up (Shift+Alt+T)' }).click();
  // The steps glide into place, so wait until all three share one row.
  await expect.poll(async () => new Set(await Promise.all([0, 1, 2].map(async (index) => Math.round((await steps.nth(index).boundingBox())?.y ?? -1)))).size).toBe(1);
  // Ask Reno opens beside the canvas, with ideas to start from (or what it needs on a server without AI).
  await page.getByRole('button', { name: 'Ask Reno' }).click();
  const builderPanel = page.getByRole('complementary', { name: 'Ask Reno' });
  await expect(builderPanel.getByText(/What should this workflow do\?|Ask Reno needs an AI/)).toBeVisible();
  await builderPanel.getByRole('button', { name: 'Close' }).click();
  await expect(builderPanel).toHaveCount(0);
  // Dry run, at the bottom of the canvas, opens its panel and closes it again.
  const dryRun = page.getByRole('button', { name: 'Dry run', exact: true });
  await dryRun.click();
  await expect(page.getByRole('complementary', { name: 'Dry run' })).toBeVisible();
  await dryRun.click();
  await expect(page.getByRole('complementary', { name: 'Dry run' })).toHaveCount(0);
  await name.fill('Fixture force push');
  await expect(page.locator('.wfSaved')).toHaveText('Saved');
  await page.getByRole('switch', { name: 'Turn the workflow on' }).click();
  await expect(page.getByRole('switch', { name: 'Turn the workflow off' })).toHaveAttribute('aria-checked', 'true');
  const editor = page.url();

  // The agent force-pushes. The workflow flags it, naming itself as the reason, then waits for an answer.
  const capture = { id: 'force-push-1', sessionId: 'fixture-session', kind: 'tool', at: Date.now(), tool: 'Bash', command: 'git push --force origin main', result: 'ok', refs: {} };
  const sent = await page.request.post(`${site}/ingest`, { headers, data: { folderLinkId: folder, folderRevision: confirmed.revision, capture } });
  expect(sent.status()).toBe(202);
  await page.getByRole('link', { name: 'Workflows', exact: true }).click();
  await expect(page.getByText('A workflow is asking you something')).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText(/^Go ahead with “Fixture force push”\? · Fixture force push · no answer in /)).toBeVisible();
  // The Runs page says the same, as a badge.
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Runs', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Force-pushed a branch, Needs your answer' })).toBeVisible();
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Workflows', exact: true }).click();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Approved. The workflow goes ahead.')).toBeVisible();
  await expect(page.getByText('A workflow is asking you something')).toHaveCount(0);
  await page.goto(editor);
  await page.getByRole('navigation', { name: 'Workflow' }).getByRole('link', { name: 'Runs', exact: true }).click();
  const run = page.getByRole('link', { name: 'Force-pushed a branch, Succeeded' });
  await expect(run).toBeVisible({ timeout: 45_000 });
  await run.click();
  await expect(page.getByText('Put it in Needs attention.')).toBeVisible();
  await expect(page.getByText('You approved.')).toBeVisible();
  await page.getByRole('link', { name: 'Open the item in the inbox' }).click();
  await expect(page.getByText('The workflow “Fixture force push” flagged it.')).toBeVisible();

  // Every run, in one table, filtered by status and workflow.
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Runs', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Runs', exact: true })).toBeVisible();
  const table = page.getByRole('table', { name: 'Runs' });
  await expect(table.getByRole('link', { name: 'Force-pushed a branch, Succeeded' })).toBeVisible();
  await expect(table.getByText('Fixture force push')).toBeVisible();
  const filters = page.getByRole('group', { name: 'Filter runs' });
  await filters.getByRole('button', { name: /^Status/ }).click();
  await page.getByRole('checkbox', { name: 'Failed' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByText('No runs match')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).first().click();
  await filters.getByRole('button', { name: /^Workflow/ }).click();
  await page.getByRole('checkbox', { name: 'Fixture force push' }).click();
  await page.keyboard.press('Escape');
  await expect(table.getByRole('link', { name: 'Force-pushed a branch, Succeeded' })).toBeVisible();

  // Pausing every workflow shows on the Workflows page, until you resume them.
  await openSettingsSection(page, 'Automation');
  const pause = page.getByRole('switch', { name: 'Pause all workflows' });
  await pause.click();
  await expect(pause).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('link', { name: 'Workflows', exact: true }).click();
  await expect(page.getByText('Workflows are paused')).toBeVisible();
  await page.getByRole('link', { name: 'Open Automation settings' }).click();
  await expect(page.getByRole('group', { name: 'Settings pages' }).getByRole('link', { name: 'Automation' })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('switch', { name: 'Pause all workflows' }).click();
  await expect(page.getByRole('switch', { name: 'Pause all workflows' })).toHaveAttribute('aria-checked', 'false');
});

test('sticky notes: each template explains itself, and you write notes in Markdown that save with the workflow', async ({ page }) => {
  await page.goto('/');
  await register(page);
  await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
  await page.goto('/workflows/templates');
  await page.locator('.wfTemplates > *', { hasText: 'Guard production database changes' }).click();
  await expect(page.getByRole('button', { name: 'Dry run' })).toBeVisible();
  await expect(page.locator('.wfNote').first()).toContainText('Fill in the steps marked with a number, then turn it on.');
  await page.getByRole('button', { name: 'Add a note' }).click();
  await page.getByRole('button', { name: 'Write a note' }).click();
  const note = page.getByRole('textbox', { name: 'Note' });
  await expect(note).toBeFocused();
  await note.fill('**Deploy freeze** on Fridays\n\n- Check CI first');
  // Clicking away shows it formatted.
  await page.locator('.react-flow__pane').click({ position: { x: 20, y: 20 } });
  await expect(page.locator('.wfNote strong', { hasText: 'Deploy freeze' })).toBeVisible();
  await expect(page.locator('.wfNote li', { hasText: 'Check CI first' })).toBeVisible();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator('.wfNote strong', { hasText: 'Deploy freeze' })).toBeVisible();
});
