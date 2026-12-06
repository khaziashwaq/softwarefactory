# Software Factory

A local ticket-to-draft-PR workflow, with a dashboard for progress, evidence and human decisions.

```text
dashboard/frontend   TypeScript + Vite monitoring UI
dashboard/backend    Python + FastAPI local API and persistent run history
agent-workflow       TypeScript + LangGraph workflow, Copilot and Claude runners
```

The API launches a separate workflow worker for each submitted ticket. It communicates over
JSON lines, not a shell command assembled from ticket text. Both agent providers use the same
readiness checks, approval gates, review loops and draft-PR publishing logic.

## Run the dashboard on Windows

Requirements: Node 20.19+ or 22.12+, Python 3.11+, Git, and `gh` for GitHub ticket access and PRs.
For Claude, use Node 22+ and a supported Claude Agent SDK environment, including Git Bash on Windows.

Install from the repository root:

```powershell
Set-Location .\agent-workflow
npm ci
Set-Location ..\dashboard\frontend
npm ci
Set-Location ..\backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e .
```

Start the API in one terminal, from the repository root:

```powershell
Set-Location .\dashboard\backend
.\.venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 8787 --workers 1
```

Start the UI in a second terminal, from the repository root:

```powershell
Set-Location .\dashboard\frontend
npm run dev
```

Open **http://127.0.0.1:5173**. API documentation is at **http://127.0.0.1:8787/docs**.
Both services bind to loopback. Keep these ports; the UI and allowed origins use them.
Do not expose this version to a LAN or the internet: it has no multi-user authentication.

Use **New ticket** to supply repository paths (or HTTPS Git URLs), a text ticket, Jira key or
GitHub issue number, and the agent provider. Multi-repository tickets need distinct repository
names. GitHub issues are read from the first repository. The dashboard polls progress every two
seconds and shows repository checks, reviewer findings, browser results, worktree locations and PRs.
Browser screenshots are shown as local paths rather than served through the API.

## Human approvals

1. **Implementation:** after readiness and planning, the run pauses. Review the plan, planned files,
   acceptance criteria, warnings and risk. **Approve implementation** resumes the graph;
   **Reject ticket** stops it without creating an implementation worktree.
2. **Publishing:** after coding, checks, reviews and applicable browser verification, the workflow
   commits locally and pauses again. **Push & open draft PRs** publishes;
   **Keep changes local** finishes without pushing.
3. **Merge:** inspect and merge the draft PR on GitHub. Neither provider merges or deploys.

Dashboard runs always ask at both gates: there is no dashboard auto-approval option.
Each pending decision has a unique ID; repeated or stale decisions are rejected. Decisions and
timestamps are stored in the run's audit trail. "Local user" identifies the decision source, not a
verified multi-user identity.

## Agent providers and credentials

- **Copilot:** authenticate the Copilot SDK's CLI/runtime on this computer as described in the
  [workflow documentation](agent-workflow/README.md). GitHub CLI credentials used for publishing
  are separate from model-provider credentials.
- **Claude Code:** select Claude in the dashboard. The integration uses
  `@anthropic-ai/claude-agent-sdk`, not the basic chat API. Supply `ANTHROPIC_API_KEY` in the
  **API terminal's environment before starting the API**, using your local secret-management
  setup. Claude API billing is separate from Copilot and Claude subscriptions. Credentials are
  not submitted through or persisted by the dashboard.
- **Atlassian:** Copilot provides the existing browser OAuth flow; its sign-in link appears in the
  dashboard. Claude uses an HTTP MCP connection. For an endpoint accepting bearer authentication,
  configure `ATLASSIAN_MCP_TOKEN` and, if needed, `ATLASSIAN_MCP_URL` in the API environment.
  Claude does not implement Copilot's runtime-managed OAuth flow. If an authenticated connection
  is unavailable, use Copilot for tickets requiring Atlassian access. A required linked Confluence
  page that cannot be read blocks the workflow; it is never silently skipped.

The Claude runner restricts reviewer tools to reading, context tools to read-oriented Atlassian
operations, and browser tools to Playwright. File edits are checked against the worktree, including
symlink destinations. The coder can execute shell commands, so this is **not an OS sandbox**:
only submit trusted repositories and tasks, and inspect generated work before publishing.
No live paid-provider calls are needed for the automated tests.

CLI use remains supported:

```powershell
Set-Location .\agent-workflow
npm start -- run --repo C:\code\app --ticket "Implement the change..." --provider claude
```

Omit `--provider` to retain Copilot as the default.

## History and interruptions

Dashboard submissions are persisted as local JSON files under `dashboard/data` (gitignored).
Normal workflow ledgers and browser artifacts remain under `agent-workflow/runs`.
Historical CLI runs are not imported into this first dashboard version.
Use `DASHBOARD_DATA_DIR` to select another dashboard history directory.

Keep the API running while agents work or wait for approval. After an API restart or shutdown,
unfinished dashboard runs become **interrupted** and cannot resume. Inspect their recorded
worktrees and branches before starting a new run. The backend never automatically replays
coding, commits, pushes or approvals. Run one API process; do not use multiple workers or reload.
History may contain ticket text, logs and verification output; keep it private.

## Verification

```powershell
Set-Location .\agent-workflow
npm run typecheck
npm test -- tests\dashboard.test.ts tests\claude.test.ts tests\graph.test.ts tests\permissions.test.ts
Set-Location ..\dashboard\frontend
npm run build
Set-Location ..\backend
.\.venv\Scripts\python.exe -m pip install -e '.[test]'
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```
