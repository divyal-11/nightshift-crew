import { execFileSync } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import { resolve } from 'node:path';
import type { FileMemoryStore } from '@future-agi/omega-memory';
import { CONFIG } from './config.js';
import type { QueuedIssue } from './scanner-planner-agent.js';
import { Logger } from './utils/logger.js';
import { resolveCmdExe, resolveGhBin, resolveGitBin, resolvePnpmBin } from './utils/resolve-bin.js';

const logger = new Logger('VerifierReporter');

export interface VerifyResult {
  ok: boolean;
  status: string;
  prUrl: string;
  summaryJson: string;
}

interface FixPayload {
  ok: boolean;
  issue: QueuedIssue;
  branchName: string;
  error?: string;
}

interface HistoryData {
  prs: Array<{ issueKey: string; rule: string; title: string; prUrl: string; branch: string; timestamp: string }>;
  failures: Array<{ issueKey: string; rule: string; reason: string; timestamp: string }>;
  incidents: Array<{ timestamp: string; message: string }>;
}

const SECRET_PATTERNS = [
  /api[_-]?key\s*[:=]\s*['"][a-zA-Z0-9_.\-]{16,}['"]/i,
  /password\s*[:=]\s*['"][^'"]{6,}['"]/i,
  /bearer\s+[a-zA-Z0-9_.\-]{20,}/i,
  /secret\s*[:=]\s*['"][^'"]{8,}['"]/i,
  /-----BEGIN (?:RSA|PRIVATE|EC|DSA) KEY-----/
];

function hasSecretInAddedLines(diffOutput: string): boolean {
  for (const line of diffOutput.split('\n')) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    if (SECRET_PATTERNS.some((pattern) => pattern.test(line))) return true;
  }
  return false;
}

function cleanupAndCheckoutMain(repoDir: string): void {
  try {
    const gitBin = resolveGitBin();
    execFileSync(gitBin, ['-C', repoDir, 'reset', '--hard', 'HEAD'], { stdio: 'inherit', shell: false });
    execFileSync(gitBin, ['-C', repoDir, 'clean', '-fd'], { stdio: 'inherit', shell: false });
    execFileSync(gitBin, ['-C', repoDir, 'checkout', 'main'], { stdio: 'inherit', shell: false });
  } catch (err) {
    logger.warn('Cleanup/checkout main encountered an error.', err);
  }
}

async function readHistory(historyPath: string): Promise<HistoryData> {
  if (!existsSync(historyPath)) return { prs: [], failures: [], incidents: [] };
  try {
    const parsed = JSON.parse(await fs.readFile(historyPath, 'utf8')) as Partial<HistoryData>;
    return {
      prs: Array.isArray(parsed.prs) ? parsed.prs : [],
      failures: Array.isArray(parsed.failures) ? parsed.failures : [],
      incidents: Array.isArray(parsed.incidents) ? parsed.incidents : []
    };
  } catch {
    return { prs: [], failures: [], incidents: [] };
  }
}

async function recordOutcome(
  issue: QueuedIssue,
  status: string,
  opts: { prUrl?: string; title?: string; branchName?: string; reason?: string; skipMemory?: boolean },
  memoryStore?: FileMemoryStore
): Promise<void> {
  const queuePath = resolve('state/queue.json');
  if (existsSync(queuePath)) {
    try {
      const data = JSON.parse(await fs.readFile(queuePath, 'utf8')) as { queue?: QueuedIssue[] };
      data.queue = (data.queue ?? []).filter((item) => item.issueKey !== issue.issueKey);
      const tmp = `${queuePath}.tmp`;
      await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
      await fs.rename(tmp, queuePath);
    } catch (err) {
      logger.warn('Failed updating queue.json after issue outcome.', err);
    }
  }

  if (memoryStore && !opts.skipMemory) {
    try {
      await memoryStore.put({
        scope: 'global',
        kind: 'episodic',
        importance: status === 'pr_opened' ? 0.9 : 0.7,
        content: `Issue ${issue.issueKey} (${issue.rule}) ended with status: ${status}${opts.reason ? ` — ${opts.reason}` : ''}`,
        tags: [issue.issueKey, issue.rule, status],
        metadata: {
          issueKey: issue.issueKey,
          rule: issue.rule,
          status,
          updatedAt: new Date().toISOString()
        }
      });
    } catch (err) {
      logger.warn('Failed saving outcome to FileMemoryStore.', err);
    }
  }

  const historyPath = resolve('state/history.json');
  try {
    await fs.mkdir(resolve('state'), { recursive: true });
    const hist = await readHistory(historyPath);
    if (status === 'pr_opened') {
      hist.prs.push({
        issueKey: issue.issueKey,
        rule: issue.rule,
        title: opts.title ?? `Automated fix for ${issue.issueKey}`,
        prUrl: opts.prUrl ?? '',
        branch: opts.branchName ?? `nightshift/${issue.issueKey.toLowerCase()}`,
        timestamp: new Date().toISOString()
      });
    } else if (status !== 'dry_run_success') {
      hist.failures.push({
        issueKey: issue.issueKey,
        rule: issue.rule,
        reason: opts.reason ?? status,
        timestamp: new Date().toISOString()
      });
    }
    const tmp = `${historyPath}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(hist, null, 2), 'utf8');
    await fs.rename(tmp, historyPath);
  } catch (err) {
    logger.warn('Failed updating history.json.', err);
  }
}

export async function runVerifierReporterAgent(
  args: unknown,
  memoryStore?: FileMemoryStore
): Promise<VerifyResult> {
  logger.info('Running Verifier & Reporter Agent...');
  const rawFixJson = typeof args === 'object' && args !== null && 'fixJson' in args
    ? String((args as { fixJson?: unknown }).fixJson ?? '')
    : '';

  if (!rawFixJson.trim()) {
    logger.info('No fix output to verify; queue is empty or previous step skipped.');
    return {
      ok: true,
      status: 'no_issues',
      prUrl: '',
      summaryJson: JSON.stringify({ status: 'no_issues' })
    };
  }

  let fixInfo: FixPayload;
  try {
    fixInfo = JSON.parse(rawFixJson) as FixPayload;
  } catch {
    return {
      ok: false,
      status: 'invalid_fix_payload',
      prUrl: '',
      summaryJson: JSON.stringify({ status: 'failed', reason: 'Invalid fixJson payload' })
    };
  }

  const repoDir = resolve(CONFIG.WORK_TARGET_REPO);
  const { issue, branchName } = fixInfo;

  if (!fixInfo.ok) {
    cleanupAndCheckoutMain(repoDir);
    const reason = fixInfo.error || 'Fixer reported failure';
    await recordOutcome(issue, 'fixer_failed', { reason, branchName }, memoryStore);
    return {
      ok: false,
      status: 'fixer_failed',
      prUrl: '',
      summaryJson: JSON.stringify({ status: 'fixer_failed', issueKey: issue.issueKey, reason })
    };
  }

  let statusOutput = '';
  let diffOutput = '';
  let aheadCommits = 0;
  let gitBin = '';
  try {
    gitBin = resolveGitBin();
    statusOutput = execFileSync(gitBin, ['-C', repoDir, 'status', '--porcelain', '--', '.', ':!.tirion', ':!.agents'], { encoding: 'utf8', shell: false });
    const aheadRaw = execFileSync(gitBin, ['-C', repoDir, 'rev-list', '--count', 'main..HEAD'], { encoding: 'utf8', shell: false }).trim();
    aheadCommits = Number.parseInt(aheadRaw, 10) || 0;
    diffOutput = aheadCommits > 0
      ? execFileSync(gitBin, ['-C', repoDir, 'diff', 'main', '--', '.', ':!.tirion', ':!.agents'], { encoding: 'utf8', shell: false })
      : execFileSync(gitBin, ['-C', repoDir, 'diff', '--', '.', ':!.tirion', ':!.agents'], { encoding: 'utf8', shell: false });
  } catch (err) {
    const reason = `git status/diff failed: ${err instanceof Error ? err.message : String(err)}`;
    logger.error(reason);
    cleanupAndCheckoutMain(repoDir);
    await recordOutcome(issue, 'git_failed', { reason, branchName }, memoryStore);
    return {
      ok: false,
      status: 'git_failed',
      prUrl: '',
      summaryJson: JSON.stringify({ status: 'git_failed', issueKey: issue.issueKey, reason })
    };
  }

  if (!statusOutput.trim() && aheadCommits === 0) {
    cleanupAndCheckoutMain(repoDir);
    await recordOutcome(issue, 'no_changes', { reason: 'Tirion exited 0 with no code changes', branchName }, memoryStore);
    return {
      ok: false,
      status: 'no_changes',
      prUrl: '',
      summaryJson: JSON.stringify({ status: 'no_changes', issueKey: issue.issueKey, reason: 'No files changed' })
    };
  }

  if (hasSecretInAddedLines(diffOutput)) {
    logger.error('SECURITY GUARD TRIGGERED: Potential secret detected in added diff lines.');
    cleanupAndCheckoutMain(repoDir);
    await recordOutcome(issue, 'secret_guard_blocked', { reason: 'Potential secret detected in diff', branchName }, memoryStore);
    return {
      ok: false,
      status: 'secret_guard_blocked',
      prUrl: '',
      summaryJson: JSON.stringify({ status: 'secret_guard_blocked', issueKey: issue.issueKey, reason: 'Secret guard triggered' })
    };
  }

  // Exact verified order for logpulse: build first (compiles @logpulse/schema), then typecheck; skip interactive next lint
  const isWin = process.platform === 'win32';
  const pnpmBin = resolvePnpmBin();
  const checkSteps = ['build', 'typecheck'];
  let failedStep = '';

  for (const step of checkSteps) {
    logger.info(`Running target check: ${step}...`);
    try {
      if (isWin) {
        execFileSync(resolveCmdExe(), ['/d', '/s', '/c', pnpmBin, '-r', 'run', step], {
          cwd: repoDir,
          stdio: 'inherit',
          shell: false
        });
      } else {
        execFileSync(pnpmBin, ['-r', 'run', step], { cwd: repoDir, stdio: 'inherit', shell: false });
      }
    } catch {
      failedStep = step;
      logger.warn(`Check '${step}' failed.`);
      break;
    }
  }

  if (failedStep) {
    cleanupAndCheckoutMain(repoDir);
    const reason = `Verification check '${failedStep}' failed`;
    await recordOutcome(issue, 'checks_failed', { reason, branchName }, memoryStore);
    return {
      ok: false,
      status: 'checks_failed',
      prUrl: '',
      summaryJson: JSON.stringify({ status: 'checks_failed', issueKey: issue.issueKey, reason })
    };
  }

  if (CONFIG.DRY_RUN) {
    logger.info(`DRY_RUN=true: build + typecheck passed for ${issue.issueKey}; reverting cleanly without pushing.`);
    cleanupAndCheckoutMain(repoDir);
    await recordOutcome(issue, 'dry_run_success', { reason: 'Passed checks in dry-run mode', branchName, skipMemory: true }, memoryStore);
    return {
      ok: true,
      status: 'dry_run_success',
      prUrl: '',
      summaryJson: JSON.stringify({ status: 'dry_run_success', issueKey: issue.issueKey })
    };
  }

  try {
    const prTitle = `fix(${issue.issueKey}): resolve ${issue.rule}`;
    const prBody = [
      'Automated fix generated by **Night Shift Crew** (Omega + Tirion + SonarQube Cloud).',
      '',
      `- **Issue Key:** \`${issue.issueKey}\``,
      `- **Sonar Rule:** \`${issue.rule}\``,
      `- **File:** \`${issue.component}\`${issue.line ? ` (line ${issue.line})` : ''}`,
      `- **Checks passed:** \`pnpm -r run build\`, \`pnpm -r run typecheck\``,
      `- **Secret diff guard:** PASSED`
    ].join('\n');

    if (statusOutput.trim()) {
      execFileSync(gitBin, ['-C', repoDir, 'add', '-A', '--', '.', ':!.tirion', ':!.agents'], { stdio: 'inherit', shell: false });
      execFileSync(gitBin, ['-C', repoDir, 'commit', '-m', prTitle], { stdio: 'inherit', shell: false });
    }
    execFileSync(gitBin, ['-C', repoDir, 'push', '-u', 'origin', branchName], { stdio: 'inherit', shell: false });

    const prUrl = execFileSync(
      resolveGhBin(),
      ['pr', 'create', '--base', 'main', '--head', branchName, '--title', prTitle, '--body', prBody, '--draft'],
      { cwd: repoDir, encoding: 'utf8', shell: false }
    ).trim();

    logger.info(`Draft Pull Request opened: ${prUrl}`);
    cleanupAndCheckoutMain(repoDir);
    await recordOutcome(issue, 'pr_opened', { prUrl, title: prTitle, branchName }, memoryStore);

    return {
      ok: true,
      status: 'pr_opened',
      prUrl,
      summaryJson: JSON.stringify({ status: 'pr_opened', issueKey: issue.issueKey, prUrl })
    };
  } catch (err) {
    const reason = `Git/PR creation failed: ${err instanceof Error ? err.message : String(err)}`;
    logger.error(reason);
    cleanupAndCheckoutMain(repoDir);
    await recordOutcome(issue, 'pr_failed', { reason, branchName }, memoryStore);
    return {
      ok: false,
      status: 'pr_failed',
      prUrl: '',
      summaryJson: JSON.stringify({ status: 'pr_failed', issueKey: issue.issueKey, reason })
    };
  }
}
