# agent-workflow

Point it at any git repository and a ticket. It plans the change, writes it on an isolated branch,
runs the repo's own checks, has three reviewers critique it, fixes what they find, verifies the
result in a real browser with Playwright, and opens a **draft PR** for a human to review.
Built on LangGraph (control flow) and the Copilot SDK (`@microsoft/copilot-sdk`, model work).

The [local dashboard](../README.md) adds a TypeScript UI and Python FastAPI backend for live
monitoring and browser-based human approvals. It supports Copilot and Claude Code through the
Claude Agent SDK. CLI commands also accept `--provider copilot|claude` (default: `copilot`);
Claude requires `ANTHROPIC_API_KEY` and has separate API billing. See the dashboard documentation
for provider-specific Atlassian authentication and restart limitations.

## Flow

```
ticket ─► intake ─► gather_context ─► check_readiness ─(blocked)─► STOP: fix the ticket or the setup
              (reads linked Confluence/Jira     │ ready / warnings
               via Atlassian MCP; stops if      ▼
               a linked page is unreadable)  write_spec ─► authorize ─► [engineer says yes] ─(no)─► STOP
                                                  (readiness + plan + risk shown; high risk always asks)
                                                     │
                                                     ▼
                                                  prepare (git worktree + install)
                                      │
                         ┌────────────▼────────────┐
                         │ code ─► checks ─(fail)──┘   shared budget: --max-rounds fix attempts
                         └──────────┬──────────────┘
                                    │ pass
              ┌──────────┬──────────┴──────────┐   run in parallel
         review_security  review_quality  review_frontend (only if UI files changed)
              └──────────┴──────────┬──────────┘
                                  triage ─(blocking findings)─► code
                                    │ clean
                              run_e2e (Playwright MCP, only for user-visible changes) ─(fail)─► code
                                    │ pass
                                 commit ─► publish_gate ─► [human approves push] ─► draft PR
```

Every failure path (checks, reviewers, browser) spends the **same** round budget, across all repos.
When it is exhausted the run stops with status `needs_human` and leaves the work in its worktrees;
nothing is committed or published.

## The delivery process

The tool follows a ticket-to-PR process with two human gates before and after the autonomous part:

1. **Ticket.** From Jira, GitHub, text or a file, plus linked Confluence pages.
2. **Readiness check.** Decides whether the ticket can be worked at all, before any planning:
   - *Environment, per repo:* the base branch is reachable (blocker); test and lint programs are
     installed, resolved from the folder each check runs in (warning); the pinned Node is installed;
     checks and guidance files exist (warnings).
   - *Ticket, by a read-only model session that also looks at the repos:* explicit acceptance criteria,
     scope (`small` to `large`), and blocking questions. A ticket that needs clarification **stops the
     run** with the questions; missing criteria or a large scope are warnings.
   Run it alone with `check`, or skip it with `--skip-readiness`.
3. **Human gate: authorize.** After planning, an engineer sees the readiness findings, the plan per
   repo, the contract and the risk, and must say yes before any code is written. `--authorize`
   pre-approves low and medium risk plans; a high-risk plan always asks. A non-interactive run without
   `--authorize` is declined, never silently approved.
4. **Autonomous execution and verification.** Implement, check, three parallel reviewers, fix loop,
   Playwright proof.
5. **Human gate: inspect and merge.** A draft PR whose description carries the evidence: checks,
   findings, browser results, the readiness warnings and who authorized the work. A human merges and
   deploys; the tool never does.

```
npm start -- check --repo C:\code\app --jira IB-123     # steps 1-2 only, changes nothing
npm start -- run --repo C:\code\app --jira IB-123       # asks to authorize, then asks before pushing
npm start -- run --repo C:\code\app --jira IB-123 --authorize --no-publish
```

## Tickets that span several repositories

Repeat `--repo` for a full-stack ticket, for example a frontend and the backend it calls:

```
npm start -- run --repo C:\code\grading-frontend --repo C:\code\platform-ia --jira IB-123
```

The same pipeline runs, with these differences:

- **One plan per repo, plus a contract.** The planner reads every repo and returns a plan for each
  repo that must change, ordered providers first, plus the exact interface they share (endpoints,
  fields, payloads, errors). A plan that names an unknown repo or lists one twice stops the run.
- **Providers before consumers.** Each repo gets its own worktree and branch. They are implemented in
  order, and a consumer is built against the provider's real diff and the contract.
- **Risk is judged per repo** by that repo's own rules; a high-risk plan in any repo needs approval,
  and the approval names the repo.
- **Checks run per repo.** A failure sends only that repo back to the coder, still showing it the
  provider's diff.
- **Reviewers see all diffs together,** so a mismatch between repos against the contract is caught,
  and each finding is routed to the repo it names (an unknown name goes to the first repo). Each repo
  applies its own `fixSeverities`.
- **Browser run with every service up.** Repos with an `e2e` config are started, backing services
  (`entry: false`) before the entry app, and Playwright drives the whole path. A failure names the
  repos most likely at fault; if unsure, every repo is asked to look.
- **One linked draft PR per changed repo.** After all are opened, the earlier ones are edited so every
  PR links to the others and carries the contract. One approval covers all pushes. A planned repo that
  ended up unchanged is skipped.

Give each repo a one-line `description` in its `.agent-workflow.yaml` so the planner knows what it is.
A repo that backs the UI but has no page of its own sets `e2e.entry: false`.

## Connect a repo

No setup is required for a typical repo:

```
npm install
npm start -- detect --repo C:\path\to\repo          # show what it will do
npm start -- run --repo C:\path\to\repo --ticket "IB-12 ..."
npm start -- run --repo https://github.com/acme/app.git --issue 42
```

`--repo` is a local path or a git URL (cloned under `workdir/clones`). Configuration is layered,
later layers win key by key:

1. **Auto-detection** of Node (npm/yarn/pnpm, jest/vitest, eslint, tsc, `.nvmrc`), Python
   (pytest, ruff, mypy), Go, Gradle, Maven, Rust and .NET. It also looks one folder down, so
   `frontend/` + `backend/` layouts get per-folder checks. It also finds the base branch and the
   guidance files (`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, `.github/copilot-instructions.md`).
   Lint scripts that would rewrite files (`--fix`, even through nested scripts) are never run.
2. **Profile**: `profiles/<repo-name>/target.yaml` kept with this tool (`--profile` to pick another).
3. **Repo file**: `.agent-workflow.yaml` committed in the target repo.

Keys (all optional): `baseBranch`, `branchPrefix`, `ticketKeyPattern`, `nodeVersion`,
`installCommand`, `guidanceFiles`, `highRisk`, `mediumRisk`, `checks`, `uiPattern`,
`fixSeverities`, `maxDiffChars`, `description`, `e2e`. Checks use `{files}` for the changed files
(absolute paths) and `whenChanged` to run only when matching files changed.

```yaml
# .agent-workflow.yaml
checks:
  - name: api-tests
    whenChanged: "^api/.*\\.py$"
    command: cd "api" && python -m pytest -q
e2e:
  startCommand: npm run dev
  url: http://localhost:5173
  readyTimeoutSec: 90
  notesFile: docs/e2e-notes.md   # login, seed data, navigation hints for the browser agent
```

## Tickets

`--ticket <text>`, `--ticket-file <path>`, `--issue <n>` (GitHub, via `gh` in the repo), or
`--jira <KEY>`. For Jira, set `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` to read the issue over
REST; without them the issue is read through the Atlassian MCP server (below).

### Linked Confluence specs and Jira issues

Before planning, the ticket is scanned for Atlassian links (`*.atlassian.net`, plus any hosts in
`ATLASSIAN_HOSTS`, comma separated). Links hidden inside Jira rich text are included. When there are
any, or when only a Jira key is known, a read-only agent session reads them through the official
Atlassian Rovo MCP server (`https://mcp.atlassian.com/v2/mcp`; `ATLASSIAN_MCP_URL` overrides it):

- **You sign in with OAuth in the browser on each run.** The tool opens the Atlassian consent page and
  prints the URL as a fallback; the token stays in memory for that run. `--remember-atlassian` keeps it
  in the OS keychain instead. If sign-in is not completed within 5 minutes the run stops.
- **Every linked Confluence page must come back with content,** matched to the link by page id or by
  the URL it was requested with. If one cannot be read (no permission, not found, sign-in failed) the
  run stops with status `needs_human` before any planning, instead of writing a spec without its spec.
  Linked Jira issues are best effort. `--no-atlassian` opts out, and then a ticket that links a
  Confluence page also stops.
- **Read-only.** Tools whose names suggest creating, editing, commenting, transitioning or deleting
  are refused even if the server labels them read-only.
- Fetched documents are capped (40k characters each, 120k total, noted in the log), passed to the spec
  stage as authoritative requirements, and listed in the ledger.
- Cloud only. Confluence Server or Data Center would need a different integration.

## Safety model

- **Your working tree is never touched.** Work happens in a `git worktree` under `workdir/`, branched
  from the remote base branch. Dependencies are installed there.
- **Permissions per stage.** Spec and reviewers are read-only. The coder can edit and run commands
  but not use the network. The browser stage can only drive the Playwright MCP server.
- **Human gates.** High-risk specs (by path rules, not model judgement) need approval before any
  code is written. Pushing and opening the PR needs a yes (`--publish` / `--no-publish` to skip the prompt).
  PRs are always drafts; the agent never merges.
- **Pinned Node.** If the repo pins a Node version, its checks run under that version when it is
  installed (nvm-windows, nvm, fnm layouts), without switching your machine-wide Node.

## Browser stage

Runs only when an `e2e` block exists, `--skip-e2e` is not set, and the spec asks for it or UI files
changed. It starts `startCommand`, waits for `url`, and gives the Playwright MCP server
(`@playwright/mcp`, headless Chrome by default; `AGENT_E2E_BROWSER`, `AGENT_PLAYWRIGHT_MCP` to
change) to a QA-role agent that executes the spec's scenarios. If the app cannot start, the stage is
reported as "not run" in the PR instead of burning fix rounds. Screenshots land in `runs/<id>/e2e`.

## Output

`runs/<id>/ledger.json` per run: status, branch, commit, PR URL, risk, fix attempts, checks,
findings, browser report, per-stage timings and the log.

## Requirements

- Node `^20.19.0 || >=22.12.0` for this tool; `git`; `gh` for publishing and GitHub issues.
- A signed-in Copilot account (`gh auth login`). A stale `GITHUB_TOKEN`/`GH_TOKEN` in the
  environment overrides the stored login and fails with "This session is not signed in"; unset it.
- Chrome for the browser stage.

## Develop

```
npm test           # unit + git-backed integration tests, no model calls
npm run typecheck
```

Prompts live in `prompts/`, the generic developer/QA workflow in `defaults/` (every repo), and
per-repo extras in `profiles/<name>/` (`dev-workflow.md`, `qa-workflow.md`).
