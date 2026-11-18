import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const service = 'reno-claude-collector';
const tokenPattern = /^reno_[a-f0-9]{64}$/;

function dpapi(encrypt: boolean, input: string) {
  const setup = [
    "$ErrorActionPreference = 'Stop'",
    "[void][Reflection.Assembly]::Load('System.Security, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b03f5f7f11d50a3a')",
    '$value = [Console]::In.ReadToEnd()',
    '$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser',
  ];
  const command = [...setup, encrypt
    ? '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($value), $null, $scope))'
    : '[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($value), $null, $scope))'].join('; ');
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')],
    { input, encoding: 'utf8', windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 5000 }).trim();
}

export function credential(directory: string) {
  const key = createHash('sha256').update(directory).digest('hex').slice(0, 24);
  const file = join(directory, 'machine.dpapi');
  const run = (name: string, args: string[], input?: string) => execFileSync(name, args, {
    input, encoding: 'utf8', windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], timeout: 5000,
  }).trim();
  return {
    put(token: string) {
      if (!tokenPattern.test(token)) throw new Error('Reno returned an invalid machine token.');
      if (process.platform === 'win32') writeFileSync(file, dpapi(true, token), { mode: 0o600 });
      else if (process.platform === 'darwin') {
        run('security', ['-i'], `add-generic-password -U -a ${key} -s ${service} -w ${token}\n`);
      } else run('secret-tool', ['store', '--label=Reno machine token', 'service', service, 'account', key], token);
    },
    get() {
      let value: string;
      if (process.platform === 'win32') value = existsSync(file) ? dpapi(false, readFileSync(file, 'utf8')) : '';
      else if (process.platform === 'darwin') value = run('security', ['find-generic-password', '-a', key, '-s', service, '-w']);
      else value = run('secret-tool', ['lookup', 'service', service, 'account', key]);
      if (!tokenPattern.test(value)) throw new Error('Machine token unavailable. Link Reno again.');
      return value;
    },
    remove() {
      if (process.platform === 'win32') { if (existsSync(file)) unlinkSync(file); }
      else if (process.platform === 'darwin') run('security', ['delete-generic-password', '-a', key, '-s', service]);
      else run('secret-tool', ['clear', 'service', service, 'account', key]);
    },
  };
}
