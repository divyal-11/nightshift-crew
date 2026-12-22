import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

function pickExisting(envOverride: string | undefined, candidates: string[], label: string): string {
  if (envOverride && envOverride.trim()) {
    const trimmed = envOverride.trim();
    if (existsSync(trimmed)) return trimmed;
  }
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error(
    `Could not locate trusted absolute path for ${label}. Set its explicit path in .env.`
  );
}

export function resolveGitBin(): string {
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files\\Git\\cmd\\git.exe',
        'C:\\Program Files (x86)\\Git\\cmd\\git.exe'
      ]
    : ['/usr/bin/git', '/usr/local/bin/git', '/opt/homebrew/bin/git'];
  return pickExisting(process.env.GIT_BIN, candidates, 'git');
}

export function resolveGhBin(): string {
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files\\GitHub CLI\\gh.exe',
        'C:\\Program Files (x86)\\GitHub CLI\\gh.exe'
      ]
    : ['/usr/bin/gh', '/usr/local/bin/gh', '/opt/homebrew/bin/gh'];
  return pickExisting(process.env.GH_BIN, candidates, 'gh');
}

export function resolvePnpmInvocation(): { cmd: string; prefixArgs: string[] } {
  const winCorepackJs = resolve('C:\\Program Files\\nodejs', 'node_modules', 'corepack', 'dist', 'pnpm.js');
  if (process.platform === 'win32' && !process.env.PNPM_BIN && existsSync(winCorepackJs)) {
    return { cmd: process.execPath, prefixArgs: [winCorepackJs] };
  }
  const candidates = process.platform === 'win32'
    ? [
        'C:\\Program Files\\nodejs\\pnpm.cmd',
        resolve(process.env.APPDATA || '', 'npm', 'pnpm.cmd')
      ]
    : ['/usr/local/bin/pnpm', '/opt/homebrew/bin/pnpm', '/usr/bin/pnpm'];
  return { cmd: pickExisting(process.env.PNPM_BIN, candidates, 'pnpm'), prefixArgs: [] };
}

export function resolveTirionBin(configured: string | undefined): string {
  const override = configured && configured !== 'tirion' ? configured : undefined;
  const candidates = process.platform === 'win32'
    ? [resolve(process.env.LOCALAPPDATA || '', 'Programs', 'tirion', 'tirion.exe')]
    : [
        resolve(process.env.HOME || '', '.local', 'bin', 'tirion'),
        resolve(process.env.HOME || '', '.tirion', 'bin', 'tirion'),
        '/usr/local/bin/tirion',
        '/opt/homebrew/bin/tirion'
      ];
  return pickExisting(override, candidates, 'tirion');
}
