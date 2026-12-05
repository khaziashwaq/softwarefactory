import { CopilotClient } from "@microsoft/copilot-sdk";
import type { PermissionHandler } from "@microsoft/copilot-sdk";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { Severity, TargetConfig } from "../config.js";
import type { AgentRequest, AssessRequest, ContextRequest, ContextResult, E2eRequest, ReviewRequest } from "../ports.js";
import type { E2eReport, Finding, Spec, TicketAssessment } from "../state.js";
import { ATLASSIAN_SERVER, DEFAULT_ATLASSIAN_URL, ensureSignedIn } from "./atlassian.js";
import { atlassianReadOnly, browserOnly, readOnly, workspaceOnly } from "./permissions.js";

const specSchema = z.object({
  summary: z.string(),
  workspaces: z.array(z.string()),
  acceptanceCriteria: z.array(z.string()),
  testPlan: z.array(z.string()),
  needsE2E: z.boolean(),
  e2eScenarios: z.array(z.string()),
  repoPlans: z.array(
    z.object({
      repo: z.string(),
      summary: z.string(),
      plannedFiles: z.array(z.string()),
      testPlan: z.array(z.string()),
    }),
  ),
  contract: z.string(),
});

const findingsSchema = z.object({
  findings: z.array(
    z.object({
      repo: z.string(),
      severity: z.enum(["high", "medium", "low"]),
      file: z.string().optional(),
      title: z.string(),
      detail: z.string(),
    }),
  ),
});

const e2eSchema = z.object({
  passed: z.boolean(),
  summary: z.string(),
  scenarios: z.array(z.object({ name: z.string(), passed: z.boolean(), notes: z.string() })),
  screenshots: z.array(z.string()),
  suspectedRepos: z.array(z.string()),
});

const assessmentSchema = z.object({
  verdict: z.enum(["ready", "needs_clarification"]),
  hasAcceptanceCriteria: z.boolean(),
  scope: z.enum(["small", "medium", "large", "unclear"]),
  blockingQuestions: z.array(z.string()),
  warnings: z.array(z.string()),
  summary: z.string(),
});

const contextSchema = z.object({
  documents: z.array(
    z.object({
      requestedUrl: z.string().optional(),
      url: z.string(),
      title: z.string(),
      kind: z.enum(["confluence", "jira", "other"]),
      content: z.string(),
    }),
  ),
  unreadable: z.array(z.object({ url: z.string(), reason: z.string() })),
});

const TIMEOUT_MS = 30 * 60 * 1000;
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;
const PLAYWRIGHT_SERVER = "playwright";
// Same pin the repos already use in .mcp.json; override to try a newer Playwright MCP.
const PLAYWRIGHT_PACKAGE = process.env.AGENT_PLAYWRIGHT_MCP ?? "@playwright/mcp@0.0.86";
const BROWSER = process.env.AGENT_E2E_BROWSER ?? "chrome";

export interface CopilotRunner {
  gatherContext(request: ContextRequest): Promise<ContextResult>;
  assessTicket(request: AssessRequest, repos: TargetConfig[]): Promise<TicketAssessment>;
  proposeSpec(ticket: string, guidance: string, repos: TargetConfig[]): Promise<Spec>;
  runCoder(request: AgentRequest): Promise<void>;
  review(request: ReviewRequest): Promise<Finding[]>;
  runE2e(request: E2eRequest, artifactsDir: string): Promise<E2eReport>;
  close(): Promise<void>;
}

const bullets = (items: string[]) => items.map((item) => `- ${item}`).join("\n");

function playwrightServer(artifactsDir: string) {
  const args = ["-y", PLAYWRIGHT_PACKAGE, "--browser", BROWSER, "--headless", "--output-dir", artifactsDir];
  // npx is a .cmd shim on Windows, which cannot be spawned directly.
  return process.platform === "win32"
    ? { command: "cmd", args: ["/c", "npx", ...args], workingDirectory: artifactsDir, tools: ["*"] }
    : { command: "npx", args, workingDirectory: artifactsDir, tools: ["*"] };
}

export interface RunnerOptions {
  model?: string;
  atlassianUrl?: string;
  // Keep the Atlassian token in the OS keychain so later runs need no browser sign-in.
  rememberAtlassian?: boolean;
  onSignIn?: (url: string) => void;
}

export function createCopilotRunner(promptsDir: string, options: RunnerOptions = {}): CopilotRunner {
  const { model } = options;
  const client = new CopilotClient({ mode: "coding-agent" });
  let started: Promise<void> | undefined;
  const ensureStarted = () => (started ??= client.start());
  const loadPrompt = (name: string) => readFile(path.join(promptsDir, `${name}.md`), "utf8");

  async function open(promptName: string, workingDirectory: string, onRequest: PermissionHandler, extra: Record<string, unknown> = {}) {
    await ensureStarted();
    return client.createSession({
      model,
      workingDirectory,
      systemMessage: { mode: "append", content: await loadPrompt(promptName) },
      permissions: { onRequest },
      ...extra,
    });
  }

  return {
    async gatherContext({ ticket, links, jiraKey, workingDirectory }) {
      const denied = new Set<string>();
      await using session = await open("context", workingDirectory, atlassianReadOnly(ATLASSIAN_SERVER, (tool) => denied.add(tool)), {
        mcp: {
          servers: { [ATLASSIAN_SERVER]: { type: "http", url: options.atlassianUrl ?? DEFAULT_ATLASSIAN_URL, tools: ["*"] } },
          oauthTokenStorage: options.rememberAtlassian ? "persistent" : "in-memory",
        },
      });
      await ensureSignedIn(session, { onUrl: options.onSignIn ?? (() => undefined), timeoutMs: SIGN_IN_TIMEOUT_MS });
      const prompt = [
        `Ticket:\n${ticket}`,
        links.length ? `Atlassian links found in the ticket (each must be read):\n${links.map((link) => `- [${link.kind}] ${link.url}`).join("\n")}` : "",
        jiraKey ? `Jira issue to read yourself: ${jiraKey}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      const result = await session.sendAndWait({ prompt }, contextSchema, TIMEOUT_MS);
      if (denied.size > 0) console.warn(`Atlassian tools blocked as non-read-only: ${[...denied].join(", ")}`);
      return result;
    },

    async assessTicket({ ticket, guidance }, repos) {
      await using session = await open("readiness", repos[0].repoPath, readOnly, {
        filesystem: { additionalDirectories: repos.slice(1).map((repo) => repo.repoPath) },
      });
      const listing = repos.map((repo) => `- ${repo.name}: ${repo.repoPath}${repo.description ? ` - ${repo.description}` : ""}`).join("\n");
      const prompt = `Repositories the change would happen in:\n${listing}\n\nRepository guidance:\n${guidance}\n\nTicket:\n${ticket}`;
      return await session.sendAndWait({ prompt }, assessmentSchema, TIMEOUT_MS);
    },

    async proposeSpec(ticket, guidance, repos) {
      // The planner reads every repo; the first is its working directory and the rest are extra readable roots.
      await using session = await open("spec", repos[0].repoPath, readOnly, {
        filesystem: { additionalDirectories: repos.slice(1).map((repo) => repo.repoPath) },
      });
      const listing = repos
        .map((repo) => `- ${repo.name}: ${repo.repoPath}${repo.ecosystems?.length ? ` (${repo.ecosystems.join(", ")})` : ""}${repo.description ? ` - ${repo.description}` : ""}`)
        .join("\n");
      const prompt = `Repositories in this change (use these exact names in repoPlans):\n${listing}\n\nRepository guidance:\n${guidance}\n\nTicket:\n${ticket}`;
      // `await` is required: returning the bare promise would disconnect the session before it resolves.
      return await session.sendAndWait({ prompt }, specSchema, TIMEOUT_MS);
    },

    async runCoder({ role, prompt, workingDirectory }) {
      await using session = await open(role, workingDirectory, workspaceOnly);
      await session.sendAndWait(prompt, TIMEOUT_MS);
    },

    async review({ role, guidance, spec, repos, round }) {
      await using session = await open(`review-${role}`, repos[0]?.repoPath ?? process.cwd(), readOnly, {
        filesystem: { additionalDirectories: repos.slice(1).map((repo) => repo.repoPath) },
      });
      const changes = repos.map((entry) => `### Repository: ${entry.repo}\n${entry.diff || "(empty diff)"}`).join("\n\n");
      const prompt = [
        `Repository guidance:\n${guidance}`,
        `Spec the change implements:\nSummary: ${spec.summary}\nAcceptance criteria:\n${bullets(spec.acceptanceCriteria)}${spec.contract ? `\nContract between repositories:\n${spec.contract}` : ""}`,
        `Change under review (set each finding's \`repo\` to the repository it belongs to):\n${changes}`,
      ].join("\n\n");
      const { findings } = await session.sendAndWait({ prompt }, findingsSchema, TIMEOUT_MS);
      return findings.map((finding) => ({ ...finding, severity: finding.severity as Severity, reviewer: role, round }));
    },

    async runE2e({ spec, services, notes, repoPaths }, artifactsDir) {
      await using session = await open("e2e", Object.values(repoPaths)[0], browserOnly(PLAYWRIGHT_SERVER), {
        mcp: { servers: { [PLAYWRIGHT_SERVER]: playwrightServer(artifactsDir) } },
      });
      const scenarios = spec.e2eScenarios.length ? spec.e2eScenarios : spec.acceptanceCriteria;
      const entry = services.filter((service) => service.entry);
      const backing = services.filter((service) => !service.entry);
      const prompt = [
        `The app to open in the browser: ${(entry.length ? entry : services).map((service) => `${service.url} (${service.repo})`).join(", ")}.`,
        backing.length ? `Backing services are running too: ${backing.map((service) => `${service.url} (${service.repo})`).join(", ")}.` : "",
        `Feature under test: ${spec.summary}${spec.contract ? `\nContract between repositories:\n${spec.contract}` : ""}`,
        `Scenarios to verify in the browser:\n${bullets(scenarios)}`,
        notes ? `How to reach and use this app (login, test data, navigation):\n${notes}` : "",
        `If a scenario fails, set \`suspectedRepos\` to the repositories most likely at fault (${Object.keys(repoPaths).join(", ")}); leave it empty if unsure.`,
        `Save screenshots under ${artifactsDir} and list their absolute paths.`,
      ]
        .filter(Boolean)
        .join("\n\n");
      const result = await session.sendAndWait({ prompt }, e2eSchema, TIMEOUT_MS);
      return { ran: true, ...result };
    },

    async close() {
      if (started) await client.stop();
    },
  };
}
