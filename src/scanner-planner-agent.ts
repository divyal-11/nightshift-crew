import { execFileSync } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import { resolve } from 'node:path';
import type { FileMemoryStore } from '@future-agi/omega-memory';
import { CONFIG } from './config.js';
import { Logger } from './utils/logger.js';
import { resolveGitBin } from './utils/resolve-bin.js';

const logger = new Logger('ScannerPlanner');

export interface QueuedIssue {
  issueKey: string;
  rule: string;
  component: string;
  line?: number;
  message: string;
  severity: string;
  priorityScore: number;
}

export interface SkippedSecret {
  issueKey?: string;
  rule: string;
  component: string;
  line?: number;
  message: string;
}

export interface ScanResult {
  ok: boolean;
  issueJson: string;
  queuedCount: number;
  skippedSecretsCount: number;
  qualityGateStatus: 'OK' | 'ERROR' | 'UNKNOWN';
}

interface SonarIssue {
  key: string;
  rule?: string;
  component?: string;
  line?: number;
  message?: string;
  severity?: string;
}

function normalizeGateStatus(raw: string | undefined): 'OK' | 'ERROR' | 'UNKNOWN' {
  if (raw === 'OK') return 'OK';
  if (raw === 'ERROR') return 'ERROR';
  return 'UNKNOWN';
}

function getPriorityScore(rule: string, severity: string): number {
  let score = 10;
  if (rule.includes('S7773') || rule.includes('S8786')) score += 40;
  if (severity === 'BLOCKER') score += 30;
  if (severity === 'CRITICAL') score += 20;
  if (severity === 'MAJOR') score += 15;
  return score;
}

async function loadSeenIssueKeys(memoryStore?: FileMemoryStore): Promise<Set<string>> {
  const seen = new Set<string>();
  const historyPath = resolve('state/history.json');
  if (existsSync(historyPath)) {
    try {
      const hist = JSON.parse(await fs.readFile(historyPath, 'utf8')) as {
        prs?: Array<{ issueKey?: string }>;
        failures?: Array<{ issueKey?: string }>;
      };
      for (const p of hist.prs ?? []) if (p.issueKey) seen.add(p.issueKey);
      for (const f of hist.failures ?? []) if (f.issueKey) seen.add(f.issueKey);
    } catch {
      // ignore malformed history
    }
  }
  if (!memoryStore) return seen;
  try {
    const records = await memoryStore.list('global');
    for (const rec of records) {
      const key = typeof rec.metadata?.issueKey === 'string' ? rec.metadata.issueKey : '';
      if (key) seen.add(key);
    }
  } catch (err) {
    logger.warn('Could not read FileMemoryStore; using history.json seen set.', err);
  }
  return seen;
}

function ensureTargetRepo(repoDir: string): void {
  const gitBin = resolveGitBin();
  if (!existsSync(repoDir)) {
    logger.info(`Cloning target repo from ${CONFIG.TARGET_REPO_URL} into ${repoDir}...`);
    execFileSync(gitBin, ['clone', '--depth', '1', CONFIG.TARGET_REPO_URL, repoDir], { stdio: 'inherit', shell: false });
    return;
  }
  logger.info(`Target repo exists at ${repoDir}. Fetching & checking out main...`);
  try {
    execFileSync(gitBin, ['-C', repoDir, 'fetch', 'origin', 'main'], { stdio: 'inherit', shell: false });
    execFileSync(gitBin, ['-C', repoDir, 'checkout', 'main'], { stdio: 'inherit', shell: false });
  } catch (err) {
    logger.warn('Could not cleanly fetch/checkout main; continuing with local checkout.', err);
  }
}

export async function runScannerPlannerAgent(
  _args: unknown,
  memoryStore?: FileMemoryStore
): Promise<ScanResult> {
  logger.info('Running Scanner/Planner Agent...');
  const repoDir = resolve(CONFIG.WORK_TARGET_REPO);
  await fs.mkdir(resolve('./work'), { recursive: true });
  ensureTargetRepo(repoDir);

  let sonarIssues: SonarIssue[] = [];
  let qualityGateStatus: 'OK' | 'ERROR' | 'UNKNOWN' = 'UNKNOWN';

  const sonarUrl = `https://sonarcloud.io/api/issues/search?componentKeys=${encodeURIComponent(CONFIG.TARGET_SONAR_KEY)}&resolved=false&ps=100`;
  const qgUrl = `https://sonarcloud.io/api/qualitygates/project_status?projectKey=${encodeURIComponent(CONFIG.TARGET_SONAR_KEY)}`;

  const headers: Record<string, string> = {};
  if (CONFIG.SONAR_TOKEN) {
    const b64 = Buffer.from(`${CONFIG.SONAR_TOKEN}:`).toString('base64');
    headers.Authorization = `Basic ${b64}`;
  }

  let fetchOk = false;
  try {
    const res = await fetch(sonarUrl, { headers, signal: AbortSignal.timeout(20_000) });
    if (res.ok) {
      const data = (await res.json()) as { issues?: SonarIssue[] };
      sonarIssues = data.issues ?? [];
      fetchOk = true;
    } else {
      logger.warn(`SonarCloud issues API returned HTTP ${res.status}.`);
    }
  } catch (err) {
    logger.warn('SonarCloud issues fetch failed; returning empty queue honestly.', err);
  }

  try {
    const qgRes = await fetch(qgUrl, { headers, signal: AbortSignal.timeout(20_000) });
    if (qgRes.ok) {
      const qgData = (await qgRes.json()) as { projectStatus?: { status?: string } };
      qualityGateStatus = normalizeGateStatus(qgData.projectStatus?.status);
    }
  } catch {
    qualityGateStatus = 'UNKNOWN';
  }

  const seenKeys = await loadSeenIssueKeys(memoryStore);
  const prioritizedQueue: QueuedIssue[] = [];
  const skippedSecrets: SkippedSecret[] = [];

  for (const issue of sonarIssues) {
    const rule = issue.rule ?? '';
    if (rule.startsWith('secrets:')) {
      skippedSecrets.push({
        issueKey: issue.key,
        rule,
        component: issue.component ?? 'unknown',
        line: issue.line,
        message: issue.message ?? 'Sensitive issue skipped for human review.'
      });
      continue;
    }
    if (rule.startsWith('docker:') || rule.startsWith('python')) {
      continue;
    }

    if (rule.startsWith('typescript:') || rule.startsWith('tssecurity:') || rule.startsWith('ts:')) {
      if (seenKeys.has(issue.key)) continue;
      prioritizedQueue.push({
        issueKey: issue.key,
        rule,
        component: issue.component ?? 'unknown',
        line: issue.line,
        message: issue.message ?? '',
        severity: issue.severity ?? 'MAJOR',
        priorityScore: getPriorityScore(rule, issue.severity ?? 'MAJOR')
      });
    }
  }

  prioritizedQueue.sort((a, b) => b.priorityScore - a.priorityScore);

  const stateDir = resolve('state');
  await fs.mkdir(stateDir, { recursive: true });

  const queueData = {
    updatedAt: new Date().toISOString(),
    qualityGateStatus,
    queue: prioritizedQueue.slice(0, CONFIG.MAX_ISSUES_PER_SHIFT),
    skippedSecrets
  };

  const queuePath = resolve('state/queue.json');
  const tmpPath = `${queuePath}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(queueData, null, 2), 'utf8');
  await fs.rename(tmpPath, queuePath);

  logger.info(
    `Scanner/Planner complete. Seen=${seenKeys.size}, queued=${queueData.queue.length}, skippedSecrets=${skippedSecrets.length}, gate=${qualityGateStatus}.`
  );

  return {
    ok: fetchOk,
    issueJson: queueData.queue.length > 0 ? JSON.stringify(queueData.queue[0]) : '',
    queuedCount: queueData.queue.length,
    skippedSecretsCount: skippedSecrets.length,
    qualityGateStatus
  };
}
