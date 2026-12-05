import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

export interface CommandResult {
  code: number;
  output: string;
}

export interface CommandOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

const MAX_OUTPUT_CHARS = 12_000;

// Keeps the end of the output, where test and lint failures are summarized.
const tail = (text: string) => (text.length > MAX_OUTPUT_CHARS ? `...${text.slice(-MAX_OUTPUT_CHARS)}` : text);

export function runCommand(command: string, cwd: string, options: CommandOptions = {}): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, env: options.env ?? process.env });
    let output = "";
    const timer = options.timeoutMs
      ? setTimeout(() => {
          killTree(child);
          output += `\n[timed out after ${options.timeoutMs}ms]`;
        }, options.timeoutMs)
      : undefined;
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => resolve({ code: 1, output: String(error) }));
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? 1, output: tail(output) });
    });
  });
}

// Long-running process such as a dev server. The caller owns stopping it.
export function startProcess(command: string, cwd: string, env?: NodeJS.ProcessEnv): ChildProcess {
  return spawn(command, { cwd, shell: true, env: env ?? process.env, stdio: "ignore" });
}

// `shell: true` wraps the command, so killing only the shell would orphan the server.
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill("SIGTERM");
}

export const quote = (value: string) => `"${value.replace(/"/g, '\\"')}"`;
