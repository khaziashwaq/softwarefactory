import { describe, expect, it } from "vitest";
import type { ContextResult } from "../src/ports.js";
import type { ContextDocument } from "../src/state.js";
import { fakePorts, run } from "./helpers/fakePorts.js";

const SITE = "https://acme.atlassian.net";
const SPEC_URL = `${SITE}/wiki/spaces/GRD/pages/123456/Rounding-rules`;

const confluence = (patch: Partial<ContextDocument> = {}): ContextDocument => ({
  requestedUrl: SPEC_URL,
  url: SPEC_URL,
  title: "Rounding rules",
  kind: "confluence",
  content: "Scores are rounded half away from zero.",
  ...patch,
});

const withSpec = (documents: ContextDocument[], unreadable: ContextResult["unreadable"] = []) => () => ({ documents, unreadable });
const TICKET = `IB-5 Fix rounding. Requirements are in ${SPEC_URL}`;

describe("workflow: linked Atlassian content", () => {
  it("does not touch Atlassian when the ticket links to nothing", async () => {
    const { ports, calls } = fakePorts();
    const result = await run(ports, "no-links");
    expect(calls.context).toHaveLength(0);
    expect(result.status).toBe("published");
  });

  it("reads a linked Confluence page and plans from it", async () => {
    const { ports, calls } = fakePorts({ context: withSpec([confluence()]) });
    const result = await run(ports, "with-spec", { ticket: TICKET });
    expect(calls.context).toHaveLength(1);
    expect(calls.context[0].links.map((link) => link.url)).toEqual([SPEC_URL]);
    expect(calls.specInputs[0]).toContain("Scores are rounded half away from zero.");
    expect(calls.specInputs[0]).toContain("## Linked confluence document: Rounding rules");
    expect(result.status).toBe("published");
    expect(result.context.map((doc) => doc.title)).toEqual(["Rounding rules"]);
  });

  it("stops before planning when a linked Confluence page cannot be read", async () => {
    const { ports, calls } = fakePorts({ context: withSpec([], [{ url: SPEC_URL, reason: "no permission" }]) });
    const result = await run(ports, "page-missing", { ticket: TICKET });
    expect(result.status).toBe("needs_human");
    expect(result.log.join("\n")).toContain("no permission");
    expect(calls.specInputs).toHaveLength(0);
    expect(calls.branches).toHaveLength(0);
  });

  it("stops when the model returns something other than the linked page", async () => {
    const other = confluence({ requestedUrl: undefined, url: `${SITE}/wiki/spaces/GRD/pages/999/Unrelated` });
    const { ports, calls } = fakePorts({ context: withSpec([other]) });
    const result = await run(ports, "wrong-page", { ticket: TICKET });
    expect(result.status).toBe("needs_human");
    expect(calls.specInputs).toHaveLength(0);
  });

  it("stops with the reason when sign-in or the fetch itself fails", async () => {
    const { ports, calls } = fakePorts({
      context: () => {
        throw new Error("Atlassian sign-in was not completed within 300s");
      },
    });
    const result = await run(ports, "sign-in-failed", { ticket: TICKET });
    expect(result.status).toBe("needs_human");
    expect(result.log.join("\n")).toContain("sign-in was not completed");
    expect(calls.specInputs).toHaveLength(0);
  });

  it("reads the ticket itself through Atlassian when only the Jira key is known", async () => {
    const issue: ContextDocument = { url: `${SITE}/browse/IB-7`, title: "IB-7: Rounding bug", kind: "jira", content: "Round half away from zero." };
    const { ports, calls } = fakePorts({ context: withSpec([issue]) });
    const result = await run(ports, "jira-key", { ticket: "Jira issue IB-7", jiraKey: "IB-7" });
    expect(calls.context[0].jiraKey).toBe("IB-7");
    expect(calls.specInputs[0]).toContain("Round half away from zero.");
    expect(result.ticketKey).toBe("IB-7");
    expect(result.status).toBe("published");
  });

  it("stops when the Jira issue could not be read", async () => {
    const { ports, calls } = fakePorts({ context: withSpec([]) });
    const result = await run(ports, "jira-key-missing", { ticket: "Jira issue IB-7", jiraKey: "IB-7" });
    expect(result.status).toBe("needs_human");
    expect(calls.specInputs).toHaveLength(0);
  });

  it("refuses to plan without a linked Confluence page when Atlassian access is disabled", async () => {
    const { ports, calls } = fakePorts();
    const result = await run(ports, "disabled", { ticket: TICKET, atlassian: false });
    expect(result.status).toBe("needs_human");
    expect(result.log.join("\n")).toContain("--no-atlassian");
    expect(calls.context).toHaveLength(0);
    expect(calls.specInputs).toHaveLength(0);
  });

  it("lets a ticket with only a linked Jira issue proceed when Atlassian access is disabled", async () => {
    const { ports, calls } = fakePorts();
    const result = await run(ports, "disabled-jira-link", { ticket: `IB-5 see also ${SITE}/browse/IB-6`, atlassian: false });
    expect(result.status).toBe("published");
    expect(calls.context).toHaveLength(0);
  });

  it("continues when only an optional linked Jira issue is unreadable, and says so", async () => {
    const ticket = `IB-5 ${SPEC_URL} and ${SITE}/browse/IB-6`;
    const { ports } = fakePorts({ context: withSpec([confluence()], [{ url: `${SITE}/browse/IB-6`, reason: "no access" }]) });
    const result = await run(ports, "optional-unreadable", { ticket });
    expect(result.status).toBe("published");
    expect(result.log.join("\n")).toContain("could not read optional link");
  });
});
