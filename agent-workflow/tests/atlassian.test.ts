import { describe, expect, it } from "vitest";
import { findMissing } from "../src/gates/coverage.js";
import { atlassianReadOnly } from "../src/llm/permissions.js";
import { capDocuments, renderContext } from "../src/nodes/context.js";
import { atlassianHosts, extractAtlassianLinks, normalizeUrl } from "../src/tools/atlassianLinks.js";
import type { ContextDocument } from "../src/state.js";

const SITE = "https://acme.atlassian.net";

describe("extractAtlassianLinks", () => {
  it("finds Confluence pages in every URL shape, with the page id when the URL has one", () => {
    const links = extractAtlassianLinks(`
      Spec: ${SITE}/wiki/spaces/GRD/pages/123456/Rounding+rules
      Short: ${SITE}/wiki/x/AbCdEf
      Legacy: ${SITE}/wiki/pages/viewpage.action?pageId=777
      Old: ${SITE}/wiki/display/GRD/Rounding
    `);
    expect(links.map((link) => [link.kind, link.id])).toEqual([
      ["confluence", "123456"],
      ["confluence", undefined],
      ["confluence", "777"],
      ["confluence", undefined],
    ]);
  });

  it("finds linked Jira issues from browse and board URLs", () => {
    const links = extractAtlassianLinks(`${SITE}/browse/IB-12 and ${SITE}/jira/software/projects/IB/boards/3?selectedIssue=IB-99`);
    expect(links.map((link) => [link.kind, link.id])).toEqual([["jira", "IB-12"], ["jira", "IB-99"]]);
  });

  it("strips trailing punctuation, ignores duplicates and links to other sites", () => {
    const links = extractAtlassianLinks(`(see ${SITE}/wiki/spaces/G/pages/5/Spec), again ${SITE}/wiki/spaces/G/pages/5/Spec. Also https://example.com/wiki/spaces/G/pages/9`);
    expect(links).toHaveLength(1);
    expect(links[0].url).toBe(`${SITE}/wiki/spaces/G/pages/5/Spec`);
  });

  it("accepts a self-hosted or vanity domain only when it is configured", () => {
    const url = "https://wiki.corp.example/wiki/spaces/G/pages/8/X";
    expect(extractAtlassianLinks(url)).toHaveLength(0);
    expect(extractAtlassianLinks(url, atlassianHosts("wiki.corp.example"))[0]).toMatchObject({ kind: "confluence", id: "8" });
  });
});

const doc = (patch: Partial<ContextDocument>): ContextDocument => ({ url: `${SITE}/wiki/spaces/G/pages/5/Spec`, title: "Spec", kind: "confluence", content: "Round half up.", ...patch });
const page = extractAtlassianLinks(`${SITE}/wiki/spaces/G/pages/5/Spec`);
const tiny = extractAtlassianLinks(`${SITE}/wiki/x/AbCdEf`);

describe("findMissing", () => {
  it("accepts a page matched by its page id or by the URL it was requested with", () => {
    expect(findMissing(page, "", { documents: [doc({})], unreadable: [] })).toEqual([]);
    expect(findMissing(tiny, "", { documents: [doc({ url: `${SITE}/wiki/spaces/G/pages/9/Real`, requestedUrl: `${SITE}/wiki/x/AbCdEf/` })], unreadable: [] })).toEqual([]);
  });

  it("reports a Confluence page that was not returned, using the reason the model gave", () => {
    const missing = findMissing(page, "", { documents: [], unreadable: [{ url: page[0].url, reason: "no permission" }] });
    expect(missing).toEqual([{ url: page[0].url, reason: "no permission" }]);
    expect(findMissing(page, "", { documents: [], unreadable: [] })[0].reason).toContain("not returned");
  });

  it("does not accept an empty page or a page of the wrong kind as coverage", () => {
    expect(findMissing(page, "", { documents: [doc({ content: "   " })], unreadable: [] })).toHaveLength(1);
    expect(findMissing(page, "", { documents: [doc({ kind: "other" })], unreadable: [] })).toHaveLength(1);
  });

  it("does not mistake page 55 or 1234 for page 5", () => {
    const wrong = [doc({ url: `${SITE}/wiki/spaces/G/pages/55/Other` }), doc({ url: `${SITE}/wiki/spaces/G/pages/1234/Other` })];
    expect(findMissing(page, "", { documents: wrong, unreadable: [] })).toHaveLength(1);
  });

  it("does not block on a linked Jira issue, but does require the ticket's own issue", () => {
    const jiraLink = extractAtlassianLinks(`${SITE}/browse/IB-5`);
    expect(findMissing(jiraLink, "", { documents: [], unreadable: [] })).toEqual([]);
    expect(findMissing([], "IB-1", { documents: [], unreadable: [] })).toHaveLength(1);
    expect(findMissing([], "IB-1", { documents: [doc({ kind: "jira", title: "IB-1: Rounding", url: `${SITE}/browse/IB-1` })], unreadable: [] })).toEqual([]);
  });
});

describe("context rendering", () => {
  it("labels each document with its title and source", () => {
    const text = renderContext([doc({})]);
    expect(text).toContain("## Linked confluence document: Spec");
    expect(text).toContain(`Source: ${SITE}/wiki/spaces/G/pages/5/Spec`);
    expect(text).toContain("Round half up.");
  });

  it("truncates an oversized page and keeps the total bounded, saying so", () => {
    const { documents, truncated } = capDocuments([doc({ title: "Huge", content: "x".repeat(100_000) }), doc({ title: "Second", content: "y".repeat(90_000) }), doc({ title: "Third", content: "z".repeat(60_000) })]);
    expect(truncated).toEqual(["Huge", "Second", "Third"]);
    expect(documents[0].content).toContain("truncated");
    expect(documents.reduce((sum, item) => sum + item.content.length, 0)).toBeLessThan(125_000);
  });

  it("normalizes URLs for comparison", () => {
    expect(normalizeUrl(" HTTPS://Acme.atlassian.net/wiki/x/AbC/ ")).toBe("https://acme.atlassian.net/wiki/x/abc");
  });
});

describe("atlassianReadOnly", () => {
  const decide = (request: Record<string, unknown>, denied: string[] = []) =>
    (atlassianReadOnly("atlassian", (tool) => denied.push(tool)) as unknown as (request: never) => unknown)(request as never);

  it("allows read tools and file reads", () => {
    expect(decide({ kind: "read" })).toEqual({ kind: "approve-once" });
    expect(decide({ kind: "mcp", serverName: "atlassian", toolName: "getConfluencePage", readOnly: false })).toEqual({ kind: "approve-once" });
    expect(decide({ kind: "mcp", serverName: "atlassian", toolName: "searchJiraIssuesUsingJql", readOnly: false })).toEqual({ kind: "approve-once" });
    expect(decide({ kind: "mcp", serverName: "atlassian", toolName: "lookupSomething", readOnly: true })).toEqual({ kind: "approve-once" });
  });

  it("refuses anything that could change Jira or Confluence, even when the server says it is read-only", () => {
    const denied: string[] = [];
    for (const toolName of ["createJiraIssue", "editJiraIssue", "addCommentToJiraIssue", "transitionJiraIssue", "updateConfluencePage"]) {
      expect(decide({ kind: "mcp", serverName: "atlassian", toolName, readOnly: true }, denied)).toEqual({ kind: "reject" });
    }
    expect(denied).toHaveLength(5);
  });

  it("refuses other servers, shell, writes and URLs", () => {
    expect(decide({ kind: "mcp", serverName: "other", toolName: "getThing", readOnly: true })).toEqual({ kind: "reject" });
    for (const kind of ["write", "shell", "url"]) expect(decide({ kind })).toEqual({ kind: "reject" });
  });
});
