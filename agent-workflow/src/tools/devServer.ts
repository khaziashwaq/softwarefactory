import type { E2eConfig } from "../config.js";
import { killTree, startProcess } from "./shell.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function isUp(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
    return response.status < 500;
  } catch {
    return false;
  }
}

export class DevServerError extends Error {}

export async function waitForUrl(url: string, timeoutSec: number, isReachable: (url: string) => Promise<boolean> = isUp): Promise<void> {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    if (await isReachable(url)) return;
    await sleep(1000);
  }
  throw new DevServerError(`Dev server did not answer at ${url} within ${timeoutSec}s`);
}

export interface ServerSpec {
  repo: string;
  e2e: E2eConfig;
  cwd: string;
  env: NodeJS.ProcessEnv;
}

// Starts services in the order given (backing services before the app that calls them), waits for each
// to answer, and always stops all of them, even when the browser run throws.
export async function withDevServers<T>(servers: ServerSpec[], run: () => Promise<T>, isReachable?: (url: string) => Promise<boolean>): Promise<T> {
  const children: ReturnType<typeof startProcess>[] = [];
  try {
    for (const { repo, e2e, cwd, env } of servers) {
      children.push(startProcess(e2e.startCommand, cwd, { ...env, ...e2e.env }));
      try {
        await waitForUrl(e2e.url, e2e.readyTimeoutSec, isReachable);
      } catch (error) {
        throw error instanceof DevServerError ? new DevServerError(`${repo}: ${error.message}`) : error;
      }
    }
    return await run();
  } finally {
    children.forEach(killTree);
  }
}
