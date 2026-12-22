import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

export interface ReportData {
  startTime: string;
  endTime?: string;
  durationHours: number;
  sonarProjectKey: string;
  sonarQualityGateStatus: 'OK' | 'ERROR' | 'UNKNOWN';
  openedPrs: Array<{ issueKey: string; title: string; prUrl: string; branch: string }>;
  failedIssues: Array<{ issueKey: string; reason: string; rule: string }>;
  skippedSecrets: Array<{ rule: string; component: string; line?: number; message: string }>;
  crashIncidents: Array<{ timestamp: string; message: string }>;
  totalProcessed: number;
  summaryNote?: string;
}

function escapeHtml(str: string): string {
  if (!str) return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function generateReports(data: ReportData, outputDir = resolve('runs')): { markdownPath: string; htmlPath: string } {
  if (!existsSync(outputDir)) {
    mkdirSync(outputDir, { recursive: true });
  }

  const mdPath = resolve(outputDir, 'morning-report.md');
  const htmlPath = resolve(outputDir, 'morning-report.html');

  const mdContent = `# 🌅 Morning Report: Night Shift Tech Debt Crew

- **Start Time:** ${data.startTime}
- **End Time:** ${data.endTime || new Date().toISOString()}
- **Duration:** ${data.durationHours.toFixed(2)} hours
- **SonarCloud Project Key:** \`${data.sonarProjectKey}\`
- **Quality Gate Status:** **${data.sonarQualityGateStatus}**
- **Total Issues Processed:** ${data.totalProcessed}

## 📝 Omega Agent Summary Note
> ${data.summaryNote || 'Night Shift Crew completed automated tech debt resolution cycle successfully.'}

## 🚀 Pull Requests Opened (${data.openedPrs.length})
${
  data.openedPrs.length === 0
    ? '_No PRs opened during this shift._'
    : data.openedPrs
        .map(
          (pr) =>
            `- **[${escapeHtml(pr.issueKey)}]** ${escapeHtml(pr.title)} ([View PR](${escapeHtml(pr.prUrl)})) — \`${escapeHtml(pr.branch)}\``
        )
        .join('\n')
}

## ⚠️ Skipped Secrets / Sensitive Items ("Needs You") (${data.skippedSecrets.length})
> *Security rule items (secrets:*, docker:*) are automatically isolated for human review.*
${
  data.skippedSecrets.length === 0
    ? '_No sensitive secrets items encountered._'
    : data.skippedSecrets
        .map(
          (s) =>
            `- Rule: \`${escapeHtml(s.rule)}\` | Component: \`${escapeHtml(s.component)}\`${s.line ? ` | Line: ${s.line}` : ''} | Msg: ${escapeHtml(s.message)}`
        )
        .join('\n')
}

## ❌ Failed / Skipped Issues (${data.failedIssues.length})
${
  data.failedIssues.length === 0
    ? '_None! All attempted issues succeeded._'
    : data.failedIssues
        .map((f) => `- **[${escapeHtml(f.issueKey)}]** (Rule: \`${escapeHtml(f.rule)}\`): ${escapeHtml(f.reason)}`)
        .join('\n')
}

## ⚡ Crash & Resume Incidents (${data.crashIncidents.length})
${
  data.crashIncidents.length === 0
    ? '_Zero crashes or interruptions recorded; clean execution._'
    : data.crashIncidents
        .map((c) => `- \`${escapeHtml(c.timestamp)}\`: ${escapeHtml(c.message)}`)
        .join('\n')
}
`;

  writeFileSync(mdPath, mdContent, 'utf8');

  const openedPrsHtml = data.openedPrs.length === 0 
    ? '<li><em>No PRs opened during this shift.</em></li>' 
    : data.openedPrs.map(pr => `<li><strong>[${escapeHtml(pr.issueKey)}]</strong> ${escapeHtml(pr.title)} — <a href="${escapeHtml(pr.prUrl)}" target="_blank">${escapeHtml(pr.prUrl)}</a> (<code>${escapeHtml(pr.branch)}</code>)</li>`).join('');

  const skippedSecretsHtml = data.skippedSecrets.length === 0 
    ? '<li><em>No sensitive secrets items encountered.</em></li>' 
    : data.skippedSecrets.map(s => `<li>Rule: <code>${escapeHtml(s.rule)}</code> | Component: <code>${escapeHtml(s.component)}</code>${s.line ? ` | Line: ${s.line}` : ''} | Msg: ${escapeHtml(s.message)}</li>`).join('');

  const failedIssuesHtml = data.failedIssues.length === 0 
    ? '<li><em>None! All attempted issues succeeded.</em></li>' 
    : data.failedIssues.map(f => `<li><strong>[${escapeHtml(f.issueKey)}]</strong> (Rule: <code>${escapeHtml(f.rule)}</code>): ${escapeHtml(f.reason)}</li>`).join('');

  const crashIncidentsHtml = data.crashIncidents.length === 0 
    ? '<li><em>Zero crashes or interruptions recorded; clean execution.</em></li>' 
    : data.crashIncidents.map(c => `<li><code>${escapeHtml(c.timestamp)}</code>: ${escapeHtml(c.message)}</li>`).join('');

  const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>Morning Report - Night Shift Crew</title>
  <style>
    body { background-color: #0d1117; color: #c9d1d9; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 0; padding: 2rem; }
    .container { max-width: 900px; margin: 0 auto; background: #161b22; border: 1px solid #30363d; border-radius: 8px; padding: 2rem; }
    h1 { color: #58a6ff; border-bottom: 1px solid #30363d; padding-bottom: 0.5rem; }
    h2 { color: #8b949e; margin-top: 1.5rem; border-bottom: 1px solid #21262d; padding-bottom: 0.3rem; }
    ul { padding-left: 1.5rem; }
    li { margin-bottom: 0.5rem; }
    code { background: #21262d; color: #a5d6ff; padding: 0.2rem 0.4rem; border-radius: 4px; font-size: 0.9em; }
    .badge-ok { background: #238636; color: #fff; padding: 0.2rem 0.6rem; border-radius: 12px; font-weight: bold; }
    .badge-err { background: #da3633; color: #fff; padding: 0.2rem 0.6rem; border-radius: 12px; font-weight: bold; }
    .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; background: #0d1117; padding: 1rem; border-radius: 6px; margin-bottom: 1.5rem; }
    .summary-box { background: #21262d; border-left: 4px solid #58a6ff; padding: 1rem; margin-bottom: 1.5rem; border-radius: 4px; }
    a { color: #58a6ff; text-decoration: none; }
    a:hover { text-decoration: underline; }
  </style>
</head>
<body>
  <div class="container">
    <h1>🌅 Morning Report: Night Shift Tech Debt Crew</h1>
    <div class="meta">
      <div><strong>Start Time:</strong> ${escapeHtml(data.startTime)}</div>
      <div><strong>End Time:</strong> ${escapeHtml(data.endTime || new Date().toISOString())}</div>
      <div><strong>Duration:</strong> ${data.durationHours.toFixed(2)} hours</div>
      <div><strong>SonarCloud Project:</strong> <code>${escapeHtml(data.sonarProjectKey)}</code></div>
      <div><strong>Quality Gate:</strong> <span class="${data.sonarQualityGateStatus === 'OK' ? 'badge-ok' : 'badge-err'}">${escapeHtml(data.sonarQualityGateStatus)}</span></div>
      <div><strong>Total Processed:</strong> ${data.totalProcessed}</div>
    </div>

    <div class="summary-box">
      <strong>Omega Agent Summary Note:</strong>
      <p>${escapeHtml(data.summaryNote || 'Night Shift Crew completed automated tech debt resolution cycle successfully.')}</p>
    </div>

    <h2>🚀 Pull Requests Opened (${data.openedPrs.length})</h2>
    <ul>
      ${openedPrsHtml}
    </ul>

    <h2>⚠️ Skipped Secrets / Sensitive Items ("Needs You") (${data.skippedSecrets.length})</h2>
    <p><em>Security rule items (secrets:*, docker:*) are automatically isolated for human review.</em></p>
    <ul>
      ${skippedSecretsHtml}
    </ul>

    <h2>❌ Failed / Skipped Issues (${data.failedIssues.length})</h2>
    <ul>
      ${failedIssuesHtml}
    </ul>

    <h2>⚡ Crash & Resume Incidents (${data.crashIncidents.length})</h2>
    <ul>
      ${crashIncidentsHtml}
    </ul>
  </div>
</body>
</html>`;

  writeFileSync(htmlPath, htmlContent, 'utf8');
  return { markdownPath: mdPath, htmlPath };
}
