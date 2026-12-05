import { describe, expect, it } from "vitest";
import { browserOnly, readOnly, workspaceOnly } from "../src/llm/permissions.js";

type Handler = (request: never, invocation: never) => unknown;
const decide = (handler: unknown, request: Record<string, unknown>) =>
  (handler as Handler)(request as never, { managedSettingsEnabled: false } as never);

const approve = { kind: "approve-once" };
const reject = { kind: "reject" };

describe("permission policies", () => {
  it("lets spec and review stages read but refuse every other kind of request", async () => {
    expect(await decide(readOnly, { kind: "read" })).toEqual(approve);
    for (const kind of ["write", "shell", "url", "mcp"]) expect(await decide(readOnly, { kind: kind })).toEqual(reject);
  });

  it("lets the coder edit and run commands but never reach the network", async () => {
    for (const kind of ["read", "write", "shell"]) expect(await decide(workspaceOnly, { kind })).toEqual(approve);
    expect(await decide(workspaceOnly, { kind: "url" })).toEqual(reject);
  });

  it("lets the browser stage drive only its own MCP server and read files", async () => {
    const browser = browserOnly("playwright");
    expect(await decide(browser, { kind: "read" })).toEqual(approve);
    expect(await decide(browser, { kind: "mcp", serverName: "playwright" })).toEqual(approve);
    expect(await decide(browser, { kind: "mcp", serverName: "other" })).toEqual(reject);
    for (const kind of ["write", "shell", "url"]) expect(await decide(browser, { kind })).toEqual(reject);
  });
});
