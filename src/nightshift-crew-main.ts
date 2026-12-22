import { existsSync, promises as fs, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CONFIG } from './config.js';
import { nightshiftWorkflow, runNightshiftOmegaWorkflow } from './omega/workflow.js';
import { Logger } from './utils/logger.js';
import { generateReports, type ReportData } from './utils/report.js';

const logger = new Logger('MainShift');

interface HistoryFile {
  prs: Array<{ issueKey: string; rule: string; title: string; prUrl: string; branch: string; timestamp: string }>;
  failures: Array<{ issueKey: string; rule: string; reason: string; timestamp: string }>;
  incidents: Array<{ timestamp: string; message: string }>;
}

interface SavedCheckpointFile {
  workflowRunId?: string;
  checkpoint?: {
    phase?: string;
    nextNodeIds?: string[];
    superstep?: number;
    state?: { input?: { runId: string; startTime: string } };
  };
  timestamp?: string;
}

function readHistorySync(historyPath: string): HistoryFile {
  if (!existsSync(historyPath)) return { prs: [], failures: [], incidents: [] };
  try {
    const parsed = JSON.parse(readFileSync(historyPath, 'utf8')) as Partial<HistoryFile>;
    return {
      prs: Array.isArray(parsed.prs) ? parsed.prs : [],
      failures: Array.isArray(parsed.failures) ? parsed.failures : [],
      incidents: Array.isArray(parsed.incidents) ? parsed.incidents : []
    };
  } catch {
    return { prs: [], failures: [], incidents: [] };
  }
}

async function appendIncident(historyPath: string, message: string): Promise<void> {
  const hist = readHistorySync(historyPath);
  hist.incidents.push({ timestamp: new Date().toISOString(), message });
  const tmp = `${historyPath}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(hist, null, 2), 'utf8');
  await fs.rename(tmp, historyPath);
}

function readQueueMeta(): {
  qualityGateStatus: 'OK' | 'ERROR' | 'UNKNOWN';
  skippedSecrets: Array<{ rule: string; component: string; line?: number; message: string }>;
} {
  const queuePath = resolve('state/queue.json');
  if (!existsSync(queuePath)) return { qualityGateStatus: 'UNKNOWN', skippedSecrets: [] };
  try {
    const q = JSON.parse(readFileSync(queuePath, 'utf8')) as {
      qualityGateStatus?: 'OK' | 'ERROR' | 'UNKNOWN';
      skippedSecrets?: Array<{ rule: string; component: string; line?: number; message: string }>;
    };
    return {
      qualityGateStatus: q.qualityGateStatus ?? 'UNKNOWN',
      skippedSecrets: q.skippedSecrets ?? []
    };
  } catch {
    return { qualityGateStatus: 'UNKNOWN', skippedSecrets: [] };
  }
}

export async function runNightShiftWorkflow(): Promise<void> {
  const isDemoOne = process.argv.includes('--demo-one');
  logger.info(`Starting Night Shift Crew (Mode: ${isDemoOne ? 'DEMO-ONE' : 'SHIFT'}, DryRun: ${CONFIG.DRY_RUN})...`);

  const startTimeIso = new Date().toISOString();
  const startTimeMs = Date.now();
  const stateDir = resolve('state');
  const checkpointPath = resolve('state/checkpoint.json');
  const historyPath = resolve('state/history.json');

  await fs.mkdir(stateDir, { recursive: true });

  let hasIncompleteCheckpoint = false;
  let savedCheckpointData: SavedCheckpointFile | null = null;

  if (existsSync(checkpointPath)) {
    try {
      const cpData = JSON.parse(readFileSync(checkpointPath, 'utf8')) as SavedCheckpointFile;
      const cp = cpData.checkpoint;
      if (cp && cp.phase !== 'completed' && Array.isArray(cp.nextNodeIds) && cp.nextNodeIds.length > 0) {
        hasIncompleteCheckpoint = true;
        savedCheckpointData = cpData;
        const msg = `Recovered unfinished run ${cpData.workflowRunId ?? 'unknown'} at superstep ${cp.superstep ?? '?'} (next: ${cp.nextNodeIds.join(', ')}); resuming without repeating finished steps.`;
        logger.warn(msg);
        await appendIncident(historyPath, msg);
      }
    } catch (err) {
      logger.warn('Could not parse existing checkpoint.json; starting fresh.', err);
    }
  }

  const runner = runNightshiftOmegaWorkflow({
    onEvent: async (event: unknown) => {
      const ev = event as { kind?: string; workflowRunId?: string; checkpoint?: unknown };
      if (ev.kind !== 'workflow.checkpointed') return;
      try {
        const payload = {
          workflowRunId: ev.workflowRunId,
          checkpoint: ev.checkpoint,
          timestamp: new Date().toISOString()
        };
        const tmp = `${checkpointPath}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(payload, null, 2), 'utf8');
        await fs.rename(tmp, checkpointPath);
        logger.debug('Workflow checkpoint saved atomically.', { runId: ev.workflowRunId });
      } catch (err) {
        logger.error('Failed to save workflow checkpoint.', err);
      }
    }
  });

  const shiftDurationMs = CONFIG.SHIFT_HOURS * 3600 * 1000;
  const intervalMs = Math.max(1, CONFIG.INTERVAL_MINUTES) * 60 * 1000;
  const heartbeatIntervalMs = 10 * 60 * 1000;

  let shiftAttempts = 0;
  let latestSummaryNote = '';

  const buildReportData = (endTime?: string): ReportData => {
    const hist = readHistorySync(historyPath);
    const meta = readQueueMeta();
    return {
      startTime: startTimeIso,
      endTime,
      durationHours: (Date.now() - startTimeMs) / (3600 * 1000),
      sonarProjectKey: CONFIG.TARGET_SONAR_KEY,
      sonarQualityGateStatus: meta.qualityGateStatus,
      openedPrs: hist.prs.map((p) => ({
        issueKey: p.issueKey,
        title: p.title,
        prUrl: p.prUrl,
        branch: p.branch
      })),
      failedIssues: hist.failures.map((f) => ({
        issueKey: f.issueKey,
        reason: f.reason,
        rule: f.rule
      })),
      skippedSecrets: meta.skippedSecrets,
      crashIncidents: hist.incidents,
      totalProcessed: hist.prs.length + hist.failures.length,
      summaryNote: latestSummaryNote || undefined
    };
  };

  do {
    if (shiftAttempts < CONFIG.MAX_ISSUES_PER_SHIFT || hasIncompleteCheckpoint) {
      logger.info(`Executing Omega workflow cycle #${shiftAttempts + 1}...`);
      try {
        const runInput = { runId: `shift-${Date.now()}`, startTime: startTimeIso };
        const result = hasIncompleteCheckpoint && savedCheckpointData?.checkpoint
          ? await runner.resume(
              nightshiftWorkflow,
              { input: savedCheckpointData.checkpoint.state?.input ?? runInput },
              { checkpoint: savedCheckpointData.checkpoint as never }
            )
          : await runner.run(nightshiftWorkflow, { input: runInput });

        hasIncompleteCheckpoint = false;
        savedCheckpointData = null;
        shiftAttempts++;

        if (typeof result.output === 'string') {
          latestSummaryNote = result.output.trim();
        }
        logger.info(`Workflow cycle #${shiftAttempts} finished (status: ${result.status}). ${latestSummaryNote}`);
      } catch (err) {
        hasIncompleteCheckpoint = false;
        savedCheckpointData = null;
        shiftAttempts++;
        const reason = err instanceof Error ? err.message : String(err);
        logger.error(`Workflow cycle #${shiftAttempts} failed: ${reason}`);
        await appendIncident(historyPath, `Cycle error: ${reason}`);
      }
    } else {
      logger.info(`Reached MAX_ISSUES_PER_SHIFT (${CONFIG.MAX_ISSUES_PER_SHIFT}); monitoring via heartbeats until ${CONFIG.SHIFT_HOURS}h elapse.`);
    }

    generateReports(buildReportData());

    if (isDemoOne) {
      logger.info('Demo-one mode complete. Exiting.');
      break;
    }

    if (Date.now() - startTimeMs >= shiftDurationMs) {
      logger.info('Shift duration completed. Ending shift.');
      break;
    }

    logger.info(`Sleeping ${CONFIG.INTERVAL_MINUTES} min (heartbeat every 10 min)...`);
    const sleepStart = Date.now();
    while (Date.now() - sleepStart < intervalMs && Date.now() - startTimeMs < shiftDurationMs) {
      const remainingShift = shiftDurationMs - (Date.now() - startTimeMs);
      const remainingSleep = intervalMs - (Date.now() - sleepStart);
      const chunk = Math.min(heartbeatIntervalMs, remainingSleep, remainingShift);
      if (chunk <= 0) break;
      await new Promise((r) => setTimeout(r, chunk));
      const elapsedHrs = ((Date.now() - startTimeMs) / 3600_000).toFixed(2);
      logger.info(`Heartbeat: shift active (${elapsedHrs}h / ${CONFIG.SHIFT_HOURS}h elapsed, cycles=${shiftAttempts}).`);
    }
  } while (Date.now() - startTimeMs < shiftDurationMs);

  const reports = generateReports(buildReportData(new Date().toISOString()));
  logger.info(`Night Shift complete. Morning reports generated at ${reports.markdownPath} and ${reports.htmlPath}`);
}
