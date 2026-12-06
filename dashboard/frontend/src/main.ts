import "./style.css";
import type { Run, RunSummary, Spec } from "./types";

const API = "http://127.0.0.1:8787/api";
const active = new Set(["starting", "running", "awaiting_approval"]);
const escape = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
const label = (value: string) => value.replaceAll("_", " ");
const date = (value: string) => new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const list = (items: string[]) => `<ul>${items.map((item) => `<li>${escape(item)}</li>`).join("")}</ul>`;
const badge = (status: string) => `<span class="badge ${escape(status)}">${escape(label(status))}</span>`;
const link = (url: string, text: string) => {
  try {
    if (new URL(url).protocol !== "https:") return escape(url);
    return `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(text)}</a>`;
  } catch {
    return escape(url);
  }
};
function element<T extends HTMLElement = HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`Missing UI element ${selector}`);
  return found;
}

element("#app").innerHTML = `
  <aside class="sidebar">
    <div class="brand"><span class="brand-mark">SF</span><div>Software Factory<small>DELIVERY CONTROL ROOM</small></div></div>
    <div class="nav-label">WORKSPACE</div>
    <button class="nav active" data-filter="all">All tickets <span id="all-count">0</span></button>
    <button class="nav" data-filter="approval">Needs approval <span id="approval-count">0</span></button>
    <div class="sidebar-bottom"><span class="local-dot"></span> Local workspace<small>Your approval. Your control.<br>No automatic merges.</small></div>
  </aside>
  <main>
    <header><div><div class="eyebrow">TICKET TO DRAFT PR</div><h1>Delivery overview</h1><p>Monitor the work. Review the evidence. Decide what ships.</p></div>
      <div class="header-actions"><span id="connection" class="connection">Connecting...</span><button id="new-ticket" class="primary">+ New ticket</button></div>
    </header>
    <div id="notice" role="status" aria-live="polite"></div>
    <section class="metrics" aria-label="Run metrics">
      <article><span>Total runs</span><strong id="total">0</strong><small>Tracked in this dashboard</small></article>
      <article><span>In progress</span><strong id="running">0</strong><small>Agent work in motion</small></article>
      <article class="approval-metric"><span>Awaiting approval</span><strong id="waiting">0</strong><small>Human decision required</small></article>
      <article><span>Draft PR runs</span><strong id="published">0</strong><small>Ready for GitHub review</small></article>
    </section>
    <div class="workspace"><section class="panel ticket-panel"><div class="panel-heading"><h2>Tickets</h2><span class="muted">Live updates</span></div><div id="tickets"></div></section><section id="detail" class="panel detail-panel"></section></div>
    <footer>Implementation approval &nbsp; / &nbsp; Publish approval &nbsp; / &nbsp; Human merge on GitHub</footer>
  </main>
  <dialog id="ticket-dialog">
    <form id="ticket-form"><div class="dialog-heading"><div><div class="eyebrow">START A WORKFLOW</div><h2>Submit a ticket</h2></div><button type="button" id="close-dialog" class="icon-button" aria-label="Close">X</button></div>
      <p>The agent reads and plans first. It will wait for your approval before changing code.</p>
      <label>Repository paths or HTTPS Git URLs <textarea name="repos" rows="2" placeholder="C:\\code\\my-app&#10;C:\\code\\my-api" required></textarea><small>One repository per line. Multiple repositories must have distinct names.</small></label>
      <div class="form-row"><label>Ticket source<select name="kind"><option value="text">Ticket text</option><option value="jira">Jira key</option><option value="github">GitHub issue number</option></select></label>
      <label>Agent provider<select name="provider"><option value="copilot">Copilot SDK</option><option value="claude">Claude Code / Agent SDK</option></select></label></div>
      <label>Ticket / acceptance criteria<textarea name="ticket" rows="5" placeholder="Describe the change and how to verify it..." required></textarea></label>
      <div class="form-row"><label>Model (optional)<input name="model" placeholder="Provider default" maxlength="200"></label><label>Fix attempt budget<input name="maxRounds" type="number" value="3" min="0" max="20" required></label></div>
      <details><summary>Advanced options</summary><label>Profile (single repository only)<input name="profile" placeholder="Auto-detect from repository" pattern="[A-Za-z0-9_-]+"></label>
        <label class="checkbox"><input type="checkbox" name="atlassian" checked>Read linked Atlassian pages</label>
        <label class="checkbox"><input type="checkbox" name="skipE2e">Skip browser verification (recorded in run evidence)</label>
      </details>
      <div class="form-note">Credentials stay in the backend environment. Claude requires ANTHROPIC_API_KEY and separate API billing.</div>
      <div id="form-error" class="error" role="alert"></div><button id="submit-ticket" type="submit" class="primary full-width">Submit for planning</button>
    </form>
  </dialog>`;

let runs: RunSummary[] = [];
let selected: string | null = null;
let current: Run | null = null;
let filter = "all";
let tab = "overview";
let connected = false;
let approving = false;
let polling = false;
let forceDetail = true;

async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    ...(body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail));
  return data;
}
function notice(message: string, isError = false) {
  const target = element("#notice");
  target.textContent = message;
  target.className = message ? (isError ? "notice error" : "notice") : "";
}
function title(run: RunSummary) {
  const ticket = run.request.ticket;
  return ticket.kind === "jira" ? ticket.key : ticket.kind === "github" ? `GitHub issue #${ticket.number}` : ticket.text;
}
function renderTickets() {
  element("#total").textContent = String(runs.length);
  element("#running").textContent = String(runs.filter((run) => active.has(run.status) && run.status !== "awaiting_approval").length);
  const waiting = runs.filter((run) => run.status === "awaiting_approval").length;
  element("#waiting").textContent = String(waiting);
  element("#all-count").textContent = String(runs.length);
  element("#approval-count").textContent = String(waiting);
  element("#published").textContent = String(runs.filter((run) => run.status === "published").length);
  const visible = runs.filter((run) => filter !== "approval" || run.status === "awaiting_approval");
  element("#tickets").innerHTML = visible.length ? visible.map((run) => `
    <button class="ticket ${selected === run.id ? "selected" : ""}" data-run="${escape(run.id)}">
      <div class="ticket-top"><span class="provider">${escape(run.request.provider)}</span><span class="muted">${date(run.createdAt)}</span></div>
      <h3>${escape(title(run).slice(0, 100))}</h3><div class="repo-line">${escape(run.request.repos.map((repo) => repo.split(/[\\/]/).filter(Boolean).pop()).join(" + "))}</div>
      <div class="ticket-bottom">${badge(run.status)}<span class="muted">${escape(label(run.stage))}</span></div>
    </button>`).join("") : `<div class="empty small"><div class="empty-mark">${filter === "approval" ? "OK" : "SF"}</div><h3>${filter === "approval" ? "No decisions waiting" : "Your queue is clear"}</h3><p>${filter === "approval" ? "Approval requests appear here when a run pauses." : "Submit a ticket to start your first workflow."}</p></div>`;
}
function renderPlan(spec: Spec) {
  return `<p>${escape(spec.summary)}</p>${spec.repoPlans.map((plan) => `<div class="repo-plan"><h4>${escape(plan.repo)}</h4><p>${escape(plan.summary)}</p><details><summary>Planned files (${plan.plannedFiles.length})</summary>${list(plan.plannedFiles)}</details>${plan.testPlan.length ? `<details><summary>Test plan</summary>${list(plan.testPlan)}</details>` : ""}</div>`).join("")}
    <h4>Acceptance criteria</h4>${list(spec.acceptanceCriteria)}${spec.contract ? `<h4>Cross-repository contract</h4><pre>${escape(spec.contract)}</pre>` : ""}`;
}
function renderApproval(run: Run) {
  const approval = run.approval;
  if (!approval) return "";
  const implement = approval.kind === "authorize";
  return `<article class="approval-card"><div class="eyebrow">HUMAN DECISION REQUIRED</div><h2>${implement ? "Authorize implementation" : "Approve publishing"}</h2>
    <p>${implement ? "No code changes have started. Review the plan and risk before allowing the agent to proceed." : "The changes are committed locally. Approval pushes the branches and opens draft PRs; it does not merge them."}</p>
    ${approval.kind === "authorize" ? `<div class="risk-line">${badge(`${approval.tier}_risk`)}${escape(approval.reasons.join("; "))}</div>
      ${approval.readiness ? `<p><strong>Readiness: ${escape(approval.readiness.verdict)}</strong> ${escape(approval.readiness.summary)}</p>${list(approval.readiness.warnings)}` : ""}
      ${renderPlan(approval.spec)}` : approval.repos.map((repo) => `<h4>${escape(repo.repo)}: ${escape(repo.title)}</h4><code>${escape(repo.branch)}</code><details><summary>Changed files (${repo.changedFiles.length})</summary>${list(repo.changedFiles)}</details>`).join("")}
    <div class="approval-actions"><button class="primary" data-decision="true" ${!connected || approving ? "disabled" : ""}>${approving ? "Sending decision..." : implement ? "Approve implementation" : "Push & open draft PRs"}</button>
      <button class="secondary" data-decision="false" ${!connected || approving ? "disabled" : ""}>${implement ? "Reject ticket" : "Keep changes local"}</button></div>
  </article>`;
}
function overview(run: Run) {
  const state = run.state;
  const stages = [["readiness", "Readiness"], ["write_spec", "Plan"], ["authorize", "Authorize"], ["code", "Implement"], ["checks", "Checks"], ["triage", "Review"], ["run_e2e", "Browser"], ["publish_gate", "Publish"]];
  const finished = new Set(state?.timings.map((item) => item.stage) ?? []);
  return `<div class="pipeline">${stages.map(([id, name]) => `<div class="pipeline-step ${id && finished.has(id) ? "done" : id === run.stage ? "current" : ""}"><span></span><small>${name}</small></div>`).join("")}</div>
    ${state?.readiness ? `<article class="content-card"><h3>Readiness ${badge(state.readiness.verdict)}</h3><p>${escape(state.readiness.summary)}</p>${list(state.readiness.blockers)}${list(state.readiness.warnings)}</article>` : ""}
    ${state?.spec && !run.approval ? `<article class="content-card"><h3>Implementation plan</h3>${renderPlan(state.spec)}</article>` : ""}
    ${state && Object.keys(state.repos).length ? `<article class="content-card"><h3>Repository results</h3>${Object.entries(state.repos).map(([repo, result]) => `<div class="repo-plan"><h4>${escape(repo)}</h4><code>${escape(result.branch)}</code><p class="muted">${escape(result.repoPath)}</p><p>${result.changedFiles.length} changed files ${result.prUrl ? ` / ${link(result.prUrl, "Open draft PR")}` : ""}</p>${result.commitSha ? `<small>Commit: ${escape(result.commitSha.slice(0, 12))}</small>` : ""}</div>`).join("")}</article>` : ""}
    ${state ? `<div class="content-card"><h3>Fix attempts</h3><p>${state.round} of ${state.maxRounds} shared attempts used</p></div>` : `<div class="empty small"><h3>Planning is getting started</h3><p>Stage progress and evidence will appear as the workflow runs.</p></div>`}`;
}
function evidence(run: Run) {
  const state = run.state;
  if (!state) return `<div class="empty small"><h3>No evidence yet</h3><p>Checks and findings appear after implementation.</p></div>`;
  return `<article class="content-card"><h3>Repository checks</h3>${Object.entries(state.repos).map(([repo, result]) => `<h4>${escape(repo)}</h4>${result.checkResults.length ? result.checkResults.map((check) => `<details><summary>${badge(check.passed ? "passed" : "failed")} ${escape(check.name)}</summary><pre>${escape(check.output)}</pre></details>`).join("") : "<p class=\"muted\">Checks have not run yet.</p>"}`).join("") || "<p class=\"muted\">No worktree prepared yet.</p>"}</article>
    <article class="content-card"><h3>Review findings (${state.findings.length})</h3>${state.findings.map((finding) => `<div class="finding"><h4>${badge(finding.severity)} ${escape(finding.title)}</h4><small>${escape(finding.repo)} / ${escape(finding.reviewer)} / attempt ${finding.round}${finding.file ? ` / ${escape(finding.file)}` : ""}</small><p>${escape(finding.detail)}</p></div>`).join("") || "<p class=\"muted\">No findings recorded yet.</p>"}</article>
    <article class="content-card"><h3>Browser verification</h3>${state.e2e ? `<p>${badge(!state.e2e.ran ? "not_run" : state.e2e.passed ? "passed" : "failed")} ${escape(state.e2e.summary)}</p>${state.e2e.scenarios.map((scenario) => `<p>${badge(scenario.passed ? "passed" : "failed")} ${escape(scenario.name)}: ${escape(scenario.notes)}</p>`).join("")}${state.e2e.screenshots.length ? `<details><summary>Screenshot paths</summary>${list(state.e2e.screenshots)}</details>` : ""}` : "<p class=\"muted\">Browser verification has not run.</p>"}</article>`;
}
function activity(run: Run) {
  return `<article class="content-card"><h3>Workflow activity</h3><ol class="activity">${(run.state?.log ?? []).map((line) => `<li>${escape(line)}</li>`).join("") || "<li>Waiting for the first workflow event...</li>"}</ol></article>
    <article class="content-card"><h3>Approval audit trail</h3>${run.decisions.map((decision) => `<p>${badge(decision.approved ? "approved" : "declined")} ${escape(label(decision.kind))} / ${escape(decision.actor)} / ${date(decision.at)}</p>`).join("") || "<p class=\"muted\">No decisions recorded.</p>"}</article>
    ${run.diagnostics.length ? `<details class="content-card"><summary>Worker diagnostics</summary><pre>${escape(run.diagnostics.join("\n"))}</pre></details>` : ""}`;
}
function renderDetail() {
  const target = element("#detail");
  if (!current || current.id !== selected) {
    target.innerHTML = `<div class="empty"><div class="empty-mark">SF</div><h2>${selected ? "Loading run..." : "Every ticket, one clear view"}</h2><p>Select a run to see its progress and evidence.<br>Approval requests pause the workflow until you decide.</p><div class="gate-guide"><span>01 &nbsp; Approve the plan</span><span>02 &nbsp; Approve publishing</span><span>03 &nbsp; Review & merge on GitHub</span></div></div>`;
    return;
  }
  const run = current;
  target.innerHTML = `<div class="detail-header"><div class="eyebrow">${escape(run.request.provider.toUpperCase())} WORKFLOW</div><h2>${escape(run.state?.ticketKey || title(run).slice(0, 100))}</h2><div class="detail-meta">${badge(run.status)}<span>${escape(label(run.stage))}</span><span>Started ${date(run.createdAt)}</span></div></div>
    <div class="detail-body">${run.error ? `<div class="notice error" role="alert">${escape(run.error)}</div>` : ""}
      ${run.signInUrl ? `<div class="notice">Atlassian sign-in required. ${link(run.signInUrl, "Open secure sign-in")} and return here. The run will stop if sign-in times out.</div>` : ""}
      ${renderApproval(run)}<div class="tabs" role="tablist">${["overview", "evidence", "activity"].map((name) => `<button role="tab" aria-selected="${tab === name}" data-tab="${name}" class="${tab === name ? "active" : ""}">${name[0]?.toUpperCase()}${name.slice(1)}</button>`).join("")}</div>
      ${tab === "overview" ? overview(run) : tab === "evidence" ? evidence(run) : activity(run)}
    </div>`;
}
async function refresh() {
  if (polling) return;
  polling = true;
  try {
    const [updated] = await Promise.all([api<RunSummary[]>("/runs"), api<{ status: string }>("/health")]);
    const reconnected = !connected;
    connected = true;
    element("#connection").textContent = "API connected";
    element("#connection").className = "connection online";
    if (reconnected) notice("");
    runs = updated;
    if (!selected && runs.length) selected = runs[0]?.id ?? null;
    const summary = runs.find((run) => run.id === selected);
    if (selected && (forceDetail || current?.id !== selected || current.revision !== summary?.revision || reconnected)) {
      current = await api<Run>(`/runs/${selected}`);
      forceDetail = false;
      renderDetail();
    }
    renderTickets();
    if (!selected) renderDetail();
  } catch (error) {
    connected = false;
    element("#connection").textContent = "API disconnected";
    element("#connection").className = "connection offline";
    notice(`Cannot reach the dashboard API. Displayed data may be stale; approvals are disabled. ${error instanceof Error ? error.message : String(error)}`, true);
    renderDetail();
  } finally {
    polling = false;
  }
}
element("#tickets").addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const id = event.target.closest<HTMLElement>("[data-run]")?.dataset.run;
  if (!id) return;
  selected = id;
  current = null;
  forceDetail = true;
  tab = "overview";
  renderTickets();
  renderDetail();
  void refresh();
});
document.querySelectorAll<HTMLButtonElement>("[data-filter]").forEach((button) => button.addEventListener("click", () => {
  filter = button.dataset.filter ?? "all";
  document.querySelectorAll("[data-filter]").forEach((item) => item.classList.toggle("active", item === button));
  renderTickets();
}));
element("#detail").addEventListener("click", async (event) => {
  if (!(event.target instanceof Element)) return;
  const tabName = event.target.closest<HTMLElement>("[data-tab]")?.dataset.tab;
  if (tabName) { tab = tabName; renderDetail(); return; }
  const decision = event.target.closest<HTMLElement>("[data-decision]")?.dataset.decision;
  if (decision === undefined || !current?.approval || !connected || approving) return;
  const runId = current.id;
  const approvalId = current.approval.id;
  approving = true;
  renderDetail();
  try {
    const result = await api<Run>(`/runs/${runId}/approval`, { approvalId, approved: decision === "true" });
    if (selected === runId) current = result;
    notice("Decision recorded. The workflow will continue according to your choice.");
    forceDetail = true;
  } catch (error) {
    notice(error instanceof Error ? error.message : String(error), true);
    forceDetail = true;
  } finally {
    approving = false;
    renderDetail();
    void refresh();
  }
});
const dialog = element<HTMLDialogElement>("#ticket-dialog");
element("#new-ticket").addEventListener("click", () => dialog.showModal());
element("#close-dialog").addEventListener("click", () => dialog.close());
element<HTMLFormElement>("#ticket-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = element<HTMLFormElement>("#ticket-form");
  const values = new FormData(form);
  const kind = String(values.get("kind"));
  const text = String(values.get("ticket") ?? "").trim();
  const button = element<HTMLButtonElement>("#submit-ticket");
  button.disabled = true;
  element("#form-error").textContent = "";
  try {
    const run = await api<Run>("/runs", {
      repos: String(values.get("repos")).split(/\r?\n/).map((repo) => repo.trim()).filter(Boolean),
      ticket: kind === "jira" ? { kind, key: text } : kind === "github" ? { kind, number: text } : { kind: "text", text },
      provider: values.get("provider"),
      ...(values.get("model") ? { model: String(values.get("model")).trim() } : {}),
      ...(values.get("profile") ? { profile: String(values.get("profile")).trim() } : {}),
      maxRounds: Number(values.get("maxRounds")),
      atlassian: values.has("atlassian"),
      skipE2e: values.has("skipE2e"),
    });
    selected = run.id;
    current = run;
    tab = "overview";
    forceDetail = true;
    dialog.close();
    notice("Ticket submitted. Implementation and publishing will each require your approval.");
    renderDetail();
    void refresh();
  } catch (error) {
    element("#form-error").textContent = error instanceof Error ? error.message : String(error);
  } finally {
    button.disabled = false;
  }
});
void refresh();
setInterval(() => { if (!document.hidden) void refresh(); }, 2000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) void refresh(); });
