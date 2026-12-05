import type { CopilotClient } from "@microsoft/copilot-sdk";

export const ATLASSIAN_SERVER = "atlassian";
export const DEFAULT_ATLASSIAN_URL = "https://mcp.atlassian.com/v2/mcp";

type Session = Awaited<ReturnType<CopilotClient["createSession"]>>;

export interface SignInOptions {
  onUrl: (url: string) => void;
  timeoutMs: number;
  pollMs?: number;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function statusOf(session: Session): Promise<{ status?: string; error?: string }> {
  const { servers } = await session.rpc.mcp.list();
  const server = servers.find((entry) => entry.name === ATLASSIAN_SERVER);
  return { status: server?.status, error: (server as { error?: string } | undefined)?.error };
}

// Starts the runtime-managed OAuth flow and waits for the person to finish it in the browser.
// The runtime listens on a loopback port for the callback and stores the token for this run only.
export async function ensureSignedIn(session: Session, { onUrl, timeoutMs, pollMs = 2000 }: SignInOptions): Promise<void> {
  if ((await statusOf(session)).status === "connected") return;

  const login = await session.rpc.mcp.oauth.login({
    serverName: ATLASSIAN_SERVER,
    clientName: "agent-workflow",
    callbackSuccessMessage: "Signed in to Atlassian. You can close this tab and return to the terminal.",
  });
  if (login.authorizationUrl) onUrl(login.authorizationUrl);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { status, error } = await statusOf(session);
    if (status === "connected") return;
    if (status === "failed") throw new Error(`Atlassian sign-in failed${error ? `: ${error}` : ""}`);
    await sleep(pollMs);
  }
  throw new Error(`Atlassian sign-in was not completed within ${Math.round(timeoutMs / 1000)}s`);
}
