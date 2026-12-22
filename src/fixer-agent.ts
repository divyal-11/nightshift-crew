import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { CONFIG } from './config.js';
import type { QueuedIssue } from './scanner-planner-agent.js';
import { Logger } from './utils/logger.js';

const logger = new Logger('FixerAgent');

export interface FixResult {
  ok: boolean;
  skipped: boolean;
  fixJson: string;
  reason: string;
}

function resolveTirionBin(): string {
  const configured = CONFIG.TIRION_BIN || 'tirion';
  if (process.platform === 'win32' && configured === 'tirion') {
    const localAppData = process.env.LOCALAPPDATA ?? '';
    const candidate = resolve(localAppData, 'Programs', 'tirion', 'tirion.exe');
    if (existsSync(candidate)) return candidate;
  }
  return configured;
}

function prepareBranch(repoDir: string, branchName: string): void {
  const existing = execFileSync('git', ['-C', repoDir, 'branch', '--list', branchName], {
    encoding: 'utf8',
    shell: false
  }).trim();

  if (existing.includes(branchName)) {
    logger.info(`Branch ${branchName} already exists — checking it out cleanly for resume.`);
    execFileSync('git', ['-C', repoDir, 'checkout', branchName], { stdio: 'inherit', shell: false });
  } else {
    execFileSync('git', ['-C', repoDir, 'checkout', 'main'], { stdio: 'inherit', shell: false });
    execFileSync('git', ['-C', repoDir, 'checkout', '-b', branchName], { stdio: 'inherit', shell: false });
  }
}

export async function runFixerAgent(args: unknown): Promise<FixResult> {
  logger.info('Running Fixer Agent...');
  const rawIssueJson = typeof args === 'object' && args !== null && 'issueJson' in args
    ? String((args as { issueJson?: unknown }).issueJson ?? '')
    : '';

  if (!rawIssueJson.trim()) {
    logger.info('No pending issues found to fix.');
    return { ok: false, skipped: true, fixJson: '', reason: 'No pending issues' };
  }

  let issue: QueuedIssue;
  try {
    issue = JSON.parse(rawIssueJson) as QueuedIssue;
  } catch {
    return { ok: false, skipped: true, fixJson: '', reason: 'Invalid issueJson payload' };
  }

  if (!issue.issueKey) {
    return { ok: false, skipped: true, fixJson: '', reason: 'Issue missing issueKey' };
  }

  const branchName = `nightshift/${issue.issueKey.toLowerCase()}`;
  const repoDir = resolve(CONFIG.WORK_TARGET_REPO);

  logger.info(`Processing issue ${issue.issueKey} (rule: ${issue.rule}, file: ${issue.component})...`);

  try {
    prepareBranch(repoDir, branchName);
  } catch (err) {
    const reason = `Git branch preparation failed: ${err instanceof Error ? err.message : String(err)}`;
    logger.error(reason);
    return {
      ok: false,
      skipped: false,
      fixJson: JSON.stringify({ ok: false, issue, branchName, error: reason }),
      reason
    };
  }

  const relativePath = issue.component.includes(':')
    ? issue.component.split(':').slice(1).join(':')
    : issue.component;

  const promptText = [
    `Fix SonarQube issue ${issue.issueKey} (${issue.rule}) in ${relativePath}${issue.line ? ` around line ${issue.line}` : ''}.`,
    `Issue message: ${issue.message}`,
    'Make the smallest clean TypeScript fix following existing repo conventions.',
    'Do NOT run git commit or git push — leave your edits uncommitted so the Verifier agent can validate and open the PR.',
    'Do NOT modify unrelated files, do NOT weaken configs, and do NOT touch secrets or passwords.'
  ].join(' ');

  const tirionBin = resolveTirionBin();
  const tirionArgs = ['-C', repoDir, '--access', 'workspace', '--mode', 'build'];
  if (CONFIG.TIRION_PROVIDER_PROFILE) {
    tirionArgs.push('--build-provider-profile', CONFIG.TIRION_PROVIDER_PROFILE);
  }
  if (CONFIG.TIRION_MODEL) {
    tirionArgs.push('--build-base-model', CONFIG.TIRION_MODEL);
  }
  tirionArgs.push('--prompt', promptText);

  const runOutcome = await new Promise<{ ok: boolean; error: string }>((resolvePromise) => {
    let stderrTail = '';
    const child = spawn(tirionBin, tirionArgs, {
      shell: false,
      stdio: ['ignore', 'inherit', 'pipe']
    });

    const timer = setTimeout(() => {
      stderrTail += '\nTimed out after 10 minutes.';
      child.kill('SIGTERM');
    }, 10 * 60 * 1000);

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      process.stderr.write(text);
      stderrTail = (stderrTail + text).slice(-600);
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      resolvePromise({ ok: false, error: `Spawn error: ${err.message}` });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolvePromise({ ok: true, error: '' });
      } else {
        resolvePromise({ ok: false, error: `Tirion exited with code ${code ?? 'null'}. ${stderrTail.trim()}` });
      }
    });
  });

  if (!runOutcome.ok) {
    logger.error(`Tirion failed on issue ${issue.issueKey}: ${runOutcome.error}`);
    return {
      ok: false,
      skipped: false,
      fixJson: JSON.stringify({ ok: false, issue, branchName, error: runOutcome.error }),
      reason: runOutcome.error
    };
  }

  return {
    ok: true,
    skipped: false,
    fixJson: JSON.stringify({ ok: true, issue, branchName, error: '' }),
    reason: 'Tirion completed cleanly'
  };
}
