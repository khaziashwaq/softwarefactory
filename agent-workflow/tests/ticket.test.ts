import { describe, expect, it } from "vitest";
import { adfToText, formatGithubIssue, formatJiraIssue, resolveTicket } from "../src/tools/ticket.js";
import type { TicketDeps } from "../src/tools/ticket.js";

const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });
const text = (value: string, href?: string) => ({ type: "text", text: value, ...(href ? { marks: [{ type: "link", attrs: { href } }] } : {}) });
const doc = (...content: unknown[]) => ({ type: "doc", content }) as never;

describe("adfToText", () => {
  it("flattens paragraphs, bullet lists and hard breaks", () => {
    const flat = adfToText(
      doc(paragraph(text("Round half up")), {
        type: "bulletList",
        content: [
          { type: "listItem", content: [paragraph(text("2.5 becomes 3"))] },
          { type: "listItem", content: [paragraph(text("-2.5 becomes -3"))] },
        ],
      }),
    );
    expect(flat).toContain("Round half up");
    expect(flat).toContain("- 2.5 becomes 3");
    expect(flat).toContain("- -2.5 becomes -3");
  });

  it("keeps link targets, because specs are usually linked rather than pasted", () => {
    const flat = adfToText(
      doc(
        paragraph(text("See the "), text("grading spec", "https://acme.atlassian.net/wiki/spaces/G/pages/42/Spec")),
        paragraph({ type: "inlineCard", attrs: { url: "https://acme.atlassian.net/wiki/spaces/G/pages/43/Other" } }),
        paragraph(text("https://example.com", "https://example.com")),
      ),
    );
    expect(flat).toContain("grading spec (https://acme.atlassian.net/wiki/spaces/G/pages/42/Spec)");
    expect(flat).toContain("https://acme.atlassian.net/wiki/spaces/G/pages/43/Other");
    expect(flat).not.toContain("https://example.com (https://example.com)");
  });
});

const deps = (overrides: Partial<TicketDeps> = {}): TicketDeps => ({
  env: { JIRA_BASE_URL: "https://acme.atlassian.net/", JIRA_EMAIL: "dev@acme.io", JIRA_API_TOKEN: "secret" },
  fetchJson: async () => ({}),
  runGh: async () => "{}",
  readText: async () => "",
  ...overrides,
});

describe("resolveTicket", () => {
  it("reads a Jira issue with basic auth and formats summary, description and comments", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const ticket = await resolveTicket({ kind: "jira", key: "IB-123" }, "/repo", deps({
      fetchJson: async (url, headers) => {
        seen.push({ url, headers });
        return {
          key: "IB-123",
          fields: {
            summary: "Rounding bug",
            issuetype: { name: "Bug" },
            description: doc(paragraph(text("Grades round down"))),
            comment: { comments: [{ author: { displayName: "Sam" }, body: doc(paragraph(text("Seen in prod"))) }] },
          },
        };
      },
    }));
    expect(seen[0].url).toBe("https://acme.atlassian.net/rest/api/3/issue/IB-123?fields=summary,description,issuetype,labels,comment");
    expect(seen[0].headers.Authorization).toBe(`Basic ${Buffer.from("dev@acme.io:secret").toString("base64")}`);
    expect(ticket.jiraKey).toBeUndefined();
    expect(ticket.text).toContain("IB-123: Rounding bug");
    expect(ticket.text).toContain("Grades round down");
    expect(ticket.text).toContain("Sam: Seen in prod");
  });

  it("hands a Jira key to the Atlassian stage when there are no REST credentials", async () => {
    const ticket = await resolveTicket({ kind: "jira", key: "IB-9" }, "/repo", deps({ env: {} }));
    expect(ticket).toEqual({ text: "Jira issue IB-9", jiraKey: "IB-9" });
  });

  it("reads a GitHub issue through gh in the repo", async () => {
    let call: { args: string; cwd: string } | undefined;
    const ticket = await resolveTicket({ kind: "github", number: "42" }, "/repo", deps({
      runGh: async (args, cwd) => {
        call = { args, cwd };
        return JSON.stringify({ number: 42, title: "Add export", body: "CSV please", labels: [{ name: "feature" }], comments: [] });
      },
    }));
    expect(call).toEqual({ args: "issue view 42 --json number,title,body,labels,comments", cwd: "/repo" });
    expect(ticket.text).toContain("#42: Add export");
    expect(ticket.text).toContain("Labels: feature");
  });

  it("passes inline text and file contents through unchanged", async () => {
    expect((await resolveTicket({ kind: "text", text: "do it" }, "/repo", deps())).text).toBe("do it");
    expect((await resolveTicket({ kind: "file", path: "t.txt" }, "/repo", deps({ readText: async () => "from file" }))).text).toBe("from file");
  });

  it("keeps only the last ten comments", () => {
    const comments = Array.from({ length: 12 }, (_, index) => ({ author: { login: "u" }, body: `c${index}` }));
    const formatted = formatGithubIssue({ number: 1, title: "t", comments });
    expect(formatted).not.toMatch(/: c1$/m);
    expect(formatted).toContain("c11");
    expect(formatJiraIssue({ key: "K-1", fields: {} })).toContain("K-1");
  });
});
