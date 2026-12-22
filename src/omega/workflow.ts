import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep,
  type AgentSpec,
  type JsonObject,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse
} from '@future-agi/omega-core';
import { FileMemoryStore } from '@future-agi/omega-memory';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { CONFIG } from '../config.js';
import { runFixerAgent } from '../fixer-agent.js';
import { runScannerPlannerAgent } from '../scanner-planner-agent.js';
import { runVerifierReporterAgent } from '../verifier-reporter-agent.js';

const memoryPath = resolve('state/memory.json');
mkdirSync(dirname(memoryPath), { recursive: true });

export const memoryStore = new FileMemoryStore(memoryPath);

const scanTool = tool({
  name: 'scan_and_plan',
  description: 'Scan SonarCloud repository and plan prioritized TypeScript issue queue',
  inputSchema: { type: 'object', properties: { runId: { type: 'string' } } },
  execute: async (args): Promise<JsonObject> => {
    const res = await runScannerPlannerAgent(args, memoryStore);
    return {
      ok: res.ok,
      issueJson: res.issueJson,
      queuedCount: res.queuedCount,
      skippedSecretsCount: res.skippedSecretsCount,
      qualityGateStatus: res.qualityGateStatus
    };
  }
});

const fixTool = tool({
  name: 'fix_issue',
  description: 'Invoke Tirion headlessly on an isolated git branch to fix the top queued issue',
  inputSchema: { type: 'object', properties: { issueJson: { type: 'string' } } },
  execute: async (args): Promise<JsonObject> => {
    const res = await runFixerAgent(args);
    return {
      ok: res.ok,
      skipped: res.skipped,
      fixJson: res.fixJson,
      reason: res.reason
    };
  }
});

const verifyTool = tool({
  name: 'verify_and_pr',
  description: 'Verify diff has no secrets, run build/typecheck, open draft PR if green, and update memory',
  inputSchema: { type: 'object', properties: { fixJson: { type: 'string' } } },
  execute: async (args): Promise<JsonObject> => {
    const res = await runVerifierReporterAgent(args, memoryStore);
    return {
      ok: res.ok,
      status: res.status,
      prUrl: res.prUrl,
      summaryJson: res.summaryJson
    };
  }
});

const toolRegistry = new ToolRegistry();
toolRegistry.register(scanTool);
toolRegistry.register(fixTool);
toolRegistry.register(verifyTool);

function extractPromptText(request: ModelRequest): string {
  const lastUser = [...request.messages].reverse().find((m) => m.role === 'user');
  if (!lastUser) return 'Summarize this night shift cycle honestly in two sentences.';
  if (typeof lastUser.content === 'string') return lastUser.content;
  return lastUser.content
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join(' ')
    .trim();
}

function buildFallbackSummary(prompt: string): string {
  const start = prompt.indexOf('{');
  const end = prompt.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(prompt.slice(start, end + 1)) as {
        status?: string;
        issueKey?: string;
        reason?: string;
        prUrl?: string;
      };
      if (parsed.status === 'pr_opened') {
        return `Opened draft PR for ${parsed.issueKey ?? 'issue'} (${parsed.prUrl ?? 'created'}) after passing build and typecheck.`;
      }
      if (parsed.status === 'dry_run_success') {
        return `Dry run succeeded for ${parsed.issueKey ?? 'issue'}: build and typecheck passed, changes reverted cleanly.`;
      }
      if (parsed.status === 'no_issues') {
        return 'No pending TypeScript SonarCloud issues remain in the queue right now; continuing shift monitoring.';
      }
      return `Issue ${parsed.issueKey ?? 'unknown'} finished with status "${parsed.status ?? 'unknown'}" (${parsed.reason ?? 'see logs for details'}).`;
    } catch {
      // fall through to generic honest note
    }
  }
  return 'Night shift cycle finished; check runs/night-shift.log for exact step-by-step details.';
}

const summaryProvider: ModelProvider = {
  id: CONFIG.OMEGA_MODEL,
  supports: ['text'],
  async generate(request: ModelRequest): Promise<ModelResponse> {
    const prompt = extractPromptText(request);
    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    if (apiKey && CONFIG.OMEGA_MODEL.startsWith('google:')) {
      try {
        const modelName = CONFIG.OMEGA_MODEL.split(':')[1] || 'gemini-3.5-flash-lite';
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
          signal: AbortSignal.timeout(15_000)
        });
        if (res.ok) {
          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (text) return { content: text };
        }
      } catch {
        // Fall back to deterministic honest summary so the overnight shift never crashes on a transient API error
      }
    }
    return { content: buildFallbackSummary(prompt) };
  }
};

const providerRegistry = new ProviderRegistry();
providerRegistry.register(summaryProvider);

const runtime = new OmegaRuntime({
  tools: toolRegistry,
  providers: providerRegistry
});

export const summaryAgentSpec: AgentSpec = {
  id: 'summary',
  name: 'Morning Report Writer',
  instructions: 'Write a concise, honest 2-sentence morning handover note strictly from the provided JSON cycle result. Never invent fixes or claim success if status failed.',
  model: CONFIG.OMEGA_MODEL,
  tools: []
};

export const nightshiftWorkflow = defineWorkflow({
  id: 'nightshift-main',
  name: 'Nightshift Tech Debt Night Crew',
  steps: [
    inputStep(),
    toolStep('scan_and_plan', 'scan_and_plan', { arguments: { runId: '{{input.runId}}' } }),
    toolStep('fix_issue', 'fix_issue', { arguments: { issueJson: '{{nodes.scan_and_plan.content.issueJson}}' } }),
    toolStep('verify_and_pr', 'verify_and_pr', { arguments: { fixJson: '{{nodes.fix_issue.content.fixJson}}' } }),
    agentStep('summary', summaryAgentSpec, {
      input: 'Write a concise, honest 2-sentence morning handover note from this JSON result: {{nodes.verify_and_pr.content.summaryJson}}'
    }),
    outputStep('final', { inputFrom: 'nodes.summary.content' })
  ]
}).workflow;

export function runNightshiftOmegaWorkflow(opts: { onEvent?: (event: unknown) => void | Promise<void> } = {}) {
  return new AgentWorkflowRunner({
    runtime,
    agents: [summaryAgentSpec],
    onEvent: opts.onEvent ?? (() => undefined)
  });
}
