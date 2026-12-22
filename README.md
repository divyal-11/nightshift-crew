# nightshift-crew

Automated **Tech Debt Night Crew** built for the [WeMakeDevs Night Shift Hackathon](https://www.wemakedevs.org/hackathons/nightshift) (Dec 17–23, 2026).

Powered by **Future AGI Omega** (crash-safe agent workflow & memory), **Sonar Tirion** (coding agent), and **SonarQube Cloud** (issue discovery & quality gate verification).

## How It Works

`nightshift-crew` runs unattended overnight on a target TypeScript repository (`divyal-11/logpulse`):

1. **Scanner / Planner (`scan_and_plan`):** Fetches live open issues and quality gate status from the SonarQube Cloud API (`https://sonarcloud.io/api/issues/search`). Filters to safe `typescript:*` and `tssecurity:*` rules, explicitly skips all `secrets:*` and `docker:*` issues (surfacing `secrets:*` metadata under **"Needs you"** in the morning report without ever reading or printing secret values), skips previously attempted issues via `state/history.json` + `@future-agi/omega-memory` `FileMemoryStore`, and writes a prioritized queue atomically to `state/queue.json`.
2. **Fixer (`fix_issue`):** Creates/resumes an isolated branch `nightshift/<issue-key>` (never pushes to `main`) and invokes **Tirion** headlessly (`tirion -C <repo> --access workspace --mode build --prompt "<issue>"`) with a 10-minute timeout and `shell: false`.
3. **Verifier & Reporter (`verify_and_pr`):** Checks both uncommitted changes and `main..HEAD` commits (excluding `.tirion/` and `.agents/`), scans added diff lines for secrets/tokens, runs the target repo's verified check order (`pnpm -r run build`, `pnpm -r run typecheck`), and only opens a **draft Pull Request** via `gh pr create --draft` if every check passes. On failure, it resets cleanly back to `main` and records the honest failure reason.
4. **Morning Report Agent (`summary`):** An Omega `agentStep` writes a concise 2-sentence handover note (backed by Gemini via `OMEGA_MODEL`, with a deterministic template fallback so transient API errors never crash the shift) and refreshes both:
   - `runs/night-shift.log` (append-only, ISO-timestamped log of every step, heartbeat, crash, and resume)
   - `runs/morning-report.md` (honest handover digest)
   - `runs/morning-report.html` (dark-mode single-page dashboard, HTML-escaped)

## Prerequisites

- **Node.js `>= 22.18`** (tested on `v24.16.0`) and **pnpm** (matching the target repo)
- **Git** and **GitHub CLI (`gh`)** signed in with `repo` access
- **Tirion CLI** installed and authenticated (`tirion auth set google` or GitHub Copilot)
- **Omega CLI** (`npm i -g @future-agi/omega`)

## Setup

```bash
npm install
cp .env.example .env
npm run build
npm test
```

Edit `.env` if you want to point at a different public repo, model, or schedule:

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `TARGET_REPO_URL` | `https://github.com/divyal-11/logpulse.git` | Target repo to scan & open draft PRs on |
| `TARGET_SONAR_KEY` | `divyal-11_logpulse` | SonarQube Cloud project key |
| `SONAR_TOKEN` | *(empty)* | Optional token (not needed for public repos) |
| `TIRION_BIN` | `tirion` | Path/name of Tirion CLI (auto-resolves `%LOCALAPPDATA%\Programs\tirion\tirion.exe` on Windows) |
| `TIRION_PROVIDER_PROFILE` | `google` | Saved Tirion provider profile |
| `TIRION_MODEL` | `gemini-3.5-flash-lite` | Model passed via `--build-base-model` |
| `OMEGA_MODEL` | `google:gemini-3.5-flash-lite` | Model used by the Omega summary `agentStep` |
| `INTERVAL_MINUTES` | `35` | Wait interval between shift cycles (heartbeat every 10 min) |
| `MAX_ISSUES_PER_SHIFT` | `12` | Max fix attempts per shift (stays alive with heartbeats until `SHIFT_HOURS`) |
| `SHIFT_HOURS` | `6.5` | Total unattended shift duration |
| `DRY_RUN` | `false` | When `true`, verifies fixes locally and reverts without pushing/opening PRs |

## Running

- **Single-issue test (great for smoke testing & pull-the-plug demo):**
  ```bash
  npm run demo-one
  ```
- **Full unattended night shift (6.5 hours):**
  ```bash
  npm run shift
  ```

## Pull-the-Plug Test (Crash-Safe Resume)

1. Run `npm run demo-one`.
2. Wait until `runs/night-shift.log` prints `Workflow checkpoint saved atomically` and starts the Fixer step, then kill the process (`Ctrl+C` or close the terminal).
3. Run `npm run demo-one` again.
4. `nightshift-crew` detects the unfinished `state/checkpoint.json` (`phase !== 'completed'`), calls `runner.resume(nightshiftWorkflow, ...)`, skips already-completed steps/branches, logs the real recovery incident into `state/history.json`, and surfaces it in `runs/morning-report.md` and `runs/morning-report.html`.

## Known Windows Notes (Hackathon Feedback)

- `@future-agi/omega-memory` `FileMemoryStore.put()` uses filesystem symlinks for its lockfile, which can return `EPERM` on Windows without Developer Mode/Admin; `nightshift-crew` logs the warning and persists seen/processed issue keys atomically in `state/history.json` so resume never loops.
- `tirion` Windows sandbox blocks `node --test` child spawning inside the interactive session with `EPERM`; unit tests run cleanly from normal PowerShell.
- On `logpulse`, `pnpm -r run build` must run before `pnpm -r run typecheck` (so `@logpulse/schema` is compiled), and `next lint` prompts interactively because `apps/web` has no ESLint config, so verification runs `['build', 'typecheck']`.

## AI Tools Used

- **Tirion (Sonar)** — Primary builder used to scaffold and implement `nightshift-crew`, and invoked headlessly at runtime to fix SonarQube issues in the target repository.
- **Future AGI Omega** — Runtime agent workflow (`AgentWorkflowRunner`, `defineWorkflow`, `toolStep`, `agentStep`), checkpointing, and `FileMemoryStore`.
- **Antigravity** — Setup guidance, architecture/code review, Windows debugging, and targeted last-mile TypeScript fixes.

## License

MIT — see [LICENSE](LICENSE).
