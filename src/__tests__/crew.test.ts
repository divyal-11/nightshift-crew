import test from 'node:test';
import assert from 'node:assert/strict';
import { loadEnv } from '../utils/env-loader.js';
import { CONFIG } from '../config.js';
import { generateReports } from '../utils/report.js';
import { existsSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

test('EnvLoader loads key value pairs correctly without overriding existing', () => {
  const testEnvPath = resolve(tmpdir(), 'test.env');
  writeFileSync(testEnvPath, 'TEST_VAR_ABC=hello_world\n# comment line\nTEST_VAR_DEF="quoted_value"\n', 'utf8');
  process.env.TEST_VAR_ABC = 'preexisting';
  loadEnv(testEnvPath);

  assert.equal(process.env.TEST_VAR_ABC, 'preexisting', 'Should not override preexisting env');
  assert.equal(process.env.TEST_VAR_DEF, 'quoted_value', 'Should load unassigned env var and trim quotes');
  
  if (existsSync(testEnvPath)) rmSync(testEnvPath);
});

test('CONFIG loads correctly with defaults', () => {
  assert.ok(CONFIG.TARGET_REPO_URL);
  assert.equal(typeof CONFIG.INTERVAL_MINUTES, 'number');
  assert.equal(typeof CONFIG.SHIFT_HOURS, 'number');
});

test('Report generator writes markdown and html reports successfully to tmpDir with XSS escaping', () => {
  const outDir = resolve(tmpdir(), 'nightshift-runs-' + Date.now());
  const data = {
    startTime: new Date().toISOString(),
    durationHours: 1.5,
    sonarProjectKey: 'test_project',
    sonarQualityGateStatus: 'OK' as const,
    openedPrs: [{ issueKey: 'AX-101', title: 'Fix <script>alert(1)</script>', prUrl: 'https://github.com/pull/1', branch: 'nightshift/ax-101' }],
    failedIssues: [],
    skippedSecrets: [{ rule: 'secrets:S2068', component: 'src/config.ts', line: 10, message: 'Potential secret' }],
    crashIncidents: [],
    totalProcessed: 1,
    summaryNote: 'All systems operational.'
  };

  const { markdownPath, htmlPath } = generateReports(data, outDir);
  assert.ok(existsSync(markdownPath), 'Markdown report should exist');
  assert.ok(existsSync(htmlPath), 'HTML report should exist');

  const mdContent = readFileSync(markdownPath, 'utf8');
  assert.ok(mdContent.includes('AX-101'));

  const htmlContent = readFileSync(htmlPath, 'utf8');
  assert.ok(htmlContent.includes('&lt;script&gt;'), 'Should escape HTML in HTML report');

  if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
});
