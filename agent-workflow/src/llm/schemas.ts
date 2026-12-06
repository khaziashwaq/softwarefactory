import { z } from "zod";

export const specSchema = z.object({
  summary: z.string(),
  workspaces: z.array(z.string()),
  acceptanceCriteria: z.array(z.string()),
  testPlan: z.array(z.string()),
  needsE2E: z.boolean(),
  e2eScenarios: z.array(z.string()),
  repoPlans: z.array(z.object({
    repo: z.string(),
    summary: z.string(),
    plannedFiles: z.array(z.string()),
    testPlan: z.array(z.string()),
  })),
  contract: z.string(),
});

export const findingsSchema = z.object({
  findings: z.array(z.object({
    repo: z.string(),
    severity: z.enum(["high", "medium", "low"]),
    file: z.string().optional(),
    title: z.string(),
    detail: z.string(),
  })),
});

export const e2eSchema = z.object({
  passed: z.boolean(),
  summary: z.string(),
  scenarios: z.array(z.object({ name: z.string(), passed: z.boolean(), notes: z.string() })),
  screenshots: z.array(z.string()),
  suspectedRepos: z.array(z.string()),
});

export const assessmentSchema = z.object({
  verdict: z.enum(["ready", "needs_clarification"]),
  hasAcceptanceCriteria: z.boolean(),
  scope: z.enum(["small", "medium", "large", "unclear"]),
  blockingQuestions: z.array(z.string()),
  warnings: z.array(z.string()),
  summary: z.string(),
});

export const contextSchema = z.object({
  documents: z.array(z.object({
    requestedUrl: z.string().optional(),
    url: z.string(),
    title: z.string(),
    kind: z.enum(["confluence", "jira", "other"]),
    content: z.string(),
  })),
  unreadable: z.array(z.object({ url: z.string(), reason: z.string() })),
});
