import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface NodeEnvDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  currentVersion: string;
  readDir: (dir: string) => string[];
  exists: (file: string) => boolean;
}

export interface NodeEnv {
  env: NodeJS.ProcessEnv;
  note?: string;
}

const defaultDeps = (): NodeEnvDeps => ({
  platform: process.platform,
  env: process.env,
  home: os.homedir(),
  currentVersion: process.version,
  readDir: (dir) => {
    try {
      return readdirSync(dir);
    } catch {
      return [];
    }
  },
  exists: existsSync,
});

const normalize = (version: string) => version.trim().replace(/^v/i, "");
const matches = (wanted: string, candidate: string) => normalize(candidate) === wanted || normalize(candidate).startsWith(`${wanted}.`);

// nvm-windows, nvm and fnm each keep one folder per version; a partial version such as "16" picks the newest match.
function installRoots(deps: NodeEnvDeps): Array<{ root: string; binSubdir: string }> {
  const { env, home, platform } = deps;
  if (platform === "win32") {
    const roots: Array<{ root: string; binSubdir: string }> = [];
    if (env.NVM_HOME) roots.push({ root: env.NVM_HOME, binSubdir: "" });
    if (env.APPDATA) roots.push({ root: path.join(env.APPDATA, "nvm"), binSubdir: "" });
    if (env.FNM_DIR) roots.push({ root: path.join(env.FNM_DIR, "node-versions"), binSubdir: "installation" });
    return roots;
  }
  return [
    { root: path.join(env.NVM_DIR ?? path.join(home, ".nvm"), "versions", "node"), binSubdir: "bin" },
    { root: path.join(env.FNM_DIR ?? path.join(home, ".local", "share", "fnm"), "node-versions"), binSubdir: path.join("installation", "bin") },
  ];
}

export function findNodeBin(version: string, deps: NodeEnvDeps = defaultDeps()): string | undefined {
  const wanted = normalize(version);
  for (const { root, binSubdir } of installRoots(deps)) {
    const match = deps
      .readDir(root)
      .filter((entry) => matches(wanted, entry))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
    if (!match) continue;
    const bin = path.join(root, match, binSubdir);
    if (deps.exists(path.join(bin, deps.platform === "win32" ? "node.exe" : "node"))) return bin;
  }
  return undefined;
}

// Builds the environment for a target's commands so they run under the Node version the repo pins,
// without switching the machine-wide Node.
export function resolveNodeEnv(version: string | undefined, deps: NodeEnvDeps = defaultDeps()): NodeEnv {
  if (!version || matches(normalize(version), deps.currentVersion)) return { env: deps.env };
  const bin = findNodeBin(version, deps);
  if (!bin) return { env: deps.env, note: `Node ${version} is pinned by the repo but not installed; using ${deps.currentVersion}` };
  const pathKey = Object.keys(deps.env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  return {
    env: { ...deps.env, [pathKey]: `${bin}${path.delimiter}${deps.env[pathKey] ?? ""}` },
    note: `using Node ${version} from ${bin}`,
  };
}
