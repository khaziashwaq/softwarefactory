import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import type { CheckDefinition } from "../config.js";

export interface DirDetection {
  ecosystems: string[];
  checks: CheckDefinition[];
  install?: string;
  nodeVersion?: string;
  // True for a package.json with workspaces: sub-packages are covered by the root scripts.
  workspaceRoot?: boolean;
}

interface PackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  workspaces?: unknown;
}

const JS_FILES = "\\.(ts|tsx|js|jsx|mjs|cjs)$";
const has = (dir: string, ...names: string[]) => names.some((name) => existsSync(path.join(dir, name)));
const SCRIPT_REFERENCE = /(?:yarn(?: run)?|npm run|pnpm(?: run)?)\s+([\w:.-]+)/g;

// A script rewrites files if it, or any script it calls, passes --fix. Following references
// matters because `lint` is often just `yarn eslint && yarn stylelint` with --fix one level down.
export function scriptUsesFix(scripts: Record<string, string>, name: string, seen = new Set<string>()): boolean {
  const body = scripts[name];
  if (body === undefined || seen.has(name)) return false;
  seen.add(name);
  if (/--fix\b/.test(body)) return true;
  return [...body.matchAll(SCRIPT_REFERENCE)].some((match) => scriptUsesFix(scripts, match[1], seen));
}

async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

async function detectNode(dir: string): Promise<DirDetection | undefined> {
  const raw = await readText(path.join(dir, "package.json"));
  if (!raw) return undefined;
  const pkg = JSON.parse(raw) as PackageJson;
  const scripts = pkg.scripts ?? {};
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const pm = has(dir, "pnpm-lock.yaml") ? "pnpm" : has(dir, "yarn.lock") ? "yarn" : "npm";
  const run = (script: string) => `${pm} run ${script}`;
  const checks: CheckDefinition[] = [];

  const testScript = ["test", "test:all", "test:unit"].find((name) => scripts[name] && !/no test specified/i.test(scripts[name]));
  if (deps.jest && !pkg.workspaces) checks.push({ name: "jest", command: "npx jest --findRelatedTests {files} --passWithNoTests", whenChanged: JS_FILES });
  else if (deps.vitest && !pkg.workspaces) checks.push({ name: "vitest", command: "npx vitest related --run {files}", whenChanged: JS_FILES });
  else if (testScript) checks.push({ name: "test", command: run(testScript), whenChanged: JS_FILES });

  // Lint scripts that would rewrite files are not run; eslint is called directly in read-only mode.
  const eslintConfigured = has(dir, ".eslintrc", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yml", "eslint.config.js", "eslint.config.mjs", "eslint.config.ts");
  if (scripts.lint && !scriptUsesFix(scripts, "lint")) checks.push({ name: "lint", command: run("lint"), whenChanged: JS_FILES });
  else if (eslintConfigured) checks.push({ name: "eslint", command: "npx eslint {files}", whenChanged: JS_FILES });

  const typecheckScript = ["typecheck", "type-check", "tsc"].find((name) => scripts[name]);
  if (typecheckScript) checks.push({ name: "typecheck", command: run(typecheckScript), whenChanged: "\\.(ts|tsx)$" });
  else if (has(dir, "tsconfig.json") && deps.typescript) checks.push({ name: "tsc", command: "npx tsc --noEmit", whenChanged: "\\.(ts|tsx)$" });

  const berry = has(dir, ".yarnrc.yml");
  const install = { pnpm: "pnpm install --frozen-lockfile", yarn: berry ? "yarn install --immutable" : "yarn install --frozen-lockfile", npm: has(dir, "package-lock.json") ? "npm ci" : "npm install" }[pm];
  const nodeVersion = (await readText(path.join(dir, ".nvmrc")))?.trim() || (await readText(path.join(dir, ".node-version")))?.trim();
  return { ecosystems: ["node"], checks, install, nodeVersion, workspaceRoot: Boolean(pkg.workspaces) };
}

async function detectPython(dir: string): Promise<DirDetection | undefined> {
  if (!has(dir, "pyproject.toml", "requirements.txt", "setup.py", "setup.cfg")) return undefined;
  const pyproject = (await readText(path.join(dir, "pyproject.toml"))) ?? "";
  const checks: CheckDefinition[] = [];
  if (has(dir, "tests", "test", "pytest.ini", "conftest.py") || /pytest/.test(pyproject)) checks.push({ name: "pytest", command: "python -m pytest -q", whenChanged: "\\.py$" });
  if (has(dir, "ruff.toml", ".ruff.toml") || /\[tool\.ruff/.test(pyproject)) checks.push({ name: "ruff", command: "ruff check {files}", whenChanged: "\\.py$" });
  if (has(dir, "mypy.ini") || /\[tool\.mypy/.test(pyproject)) checks.push({ name: "mypy", command: "python -m mypy .", whenChanged: "\\.py$" });
  return { ecosystems: ["python"], checks };
}

function detectGo(dir: string): DirDetection | undefined {
  if (!has(dir, "go.mod")) return undefined;
  const go = "\\.go$";
  return {
    ecosystems: ["go"],
    // A go.work file ties several modules together, so they are one project.
    workspaceRoot: has(dir, "go.work"),
    checks: [
      { name: "go-build", command: "go build ./...", whenChanged: go },
      { name: "go-vet", command: "go vet ./...", whenChanged: go },
      { name: "go-test", command: "go test ./...", whenChanged: go },
    ],
  };
}

async function detectJvm(dir: string): Promise<DirDetection | undefined> {
  if (has(dir, "build.gradle", "build.gradle.kts")) {
    const wrapper = has(dir, "gradlew", "gradlew.bat") ? (process.platform === "win32" ? "gradlew" : "./gradlew") : "gradle";
    return {
      ecosystems: ["gradle"],
      // settings.gradle lists the modules this build owns; one root build runs them all.
      workspaceRoot: has(dir, "settings.gradle", "settings.gradle.kts"),
      checks: [{ name: "gradle-test", command: `${wrapper} test`, whenChanged: "\\.(java|kt|kts|groovy|gradle)$" }],
    };
  }
  if (has(dir, "pom.xml")) {
    const pom = (await readText(path.join(dir, "pom.xml"))) ?? "";
    return { ecosystems: ["maven"], workspaceRoot: /<modules>/.test(pom), checks: [{ name: "maven-test", command: "mvn -q -B test", whenChanged: "\\.(java|kt|xml)$" }] };
  }
  return undefined;
}

async function detectRust(dir: string): Promise<DirDetection | undefined> {
  if (!has(dir, "Cargo.toml")) return undefined;
  const rs = "\\.rs$";
  const manifest = (await readText(path.join(dir, "Cargo.toml"))) ?? "";
  return {
    ecosystems: ["rust"],
    workspaceRoot: /^\[workspace\]/m.test(manifest),
    checks: [{ name: "cargo-test", command: "cargo test", whenChanged: rs }, { name: "cargo-clippy", command: "cargo clippy", whenChanged: rs }],
  };
}

async function detectDotnet(dir: string): Promise<DirDetection | undefined> {
  const entries = await readdir(dir).catch(() => [] as string[]);
  if (!entries.some((entry) => /\.(sln|csproj)$/.test(entry))) return undefined;
  return { ecosystems: ["dotnet"], checks: [{ name: "dotnet-test", command: "dotnet test", whenChanged: "\\.(cs|csproj)$" }] };
}

export async function detectDir(dir: string): Promise<DirDetection[]> {
  const found = await Promise.all([detectNode(dir), detectPython(dir), detectGo(dir), detectJvm(dir), detectRust(dir), detectDotnet(dir)]);
  return found.filter((entry): entry is DirDetection => entry !== undefined);
}
