import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectRepo } from "../src/detect/index.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function repo(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "detect-"));
  dirs.push(root);
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), content);
  }
  return root;
}

const pkg = (value: object) => JSON.stringify(value);
const names = (checks: Array<{ name: string }>) => checks.map((check) => check.name);

describe("detectRepo: Node", () => {
  it("uses related-test mode for jest, the yarn install command and the pinned Node version", async () => {
    const root = await repo({
      "package.json": pkg({ scripts: { test: "jest" }, devDependencies: { jest: "^29", typescript: "^5" } }),
      "yarn.lock": "",
      "tsconfig.json": "{}",
      ".nvmrc": "16.14.2\n",
      "AGENTS.md": "rules",
    });
    const { overlay, ecosystems } = await detectRepo(root);
    expect(ecosystems).toEqual(["node"]);
    expect(names(overlay.checks ?? [])).toEqual(["jest", "tsc"]);
    expect(overlay.checks?.[0].command).toContain("--findRelatedTests {files}");
    expect(overlay.installCommand).toBe("yarn install --frozen-lockfile");
    expect(overlay.nodeVersion).toBe("16.14.2");
    expect(overlay.guidanceFiles).toEqual(["AGENTS.md"]);
  });

  it("never runs a lint script that would rewrite files, even through nested scripts", async () => {
    const withFix = await repo({ "package.json": pkg({ scripts: { lint: "eslint --fix src" } }), ".eslintrc.json": "{}" });
    const nested = await repo({ "package.json": pkg({ scripts: { lint: "yarn eslint && yarn stylelint", eslint: "eslint --fix src", stylelint: "stylelint src" } }), ".eslintrc.json": "{}", "yarn.lock": "" });
    const noConfig = await repo({ "package.json": pkg({ scripts: { lint: "eslint --fix src" } }) });
    const safe = await repo({ "package.json": pkg({ scripts: { lint: "eslint src" } }) });
    expect((await detectRepo(withFix)).overlay.checks?.map((check) => check.command)).toEqual(["npx eslint {files}"]);
    expect((await detectRepo(nested)).overlay.checks?.map((check) => check.command)).toEqual(["npx eslint {files}"]);
    expect((await detectRepo(noConfig)).overlay.checks).toEqual([]);
    expect((await detectRepo(safe)).overlay.checks?.map((check) => check.command)).toEqual(["npm run lint"]);
  });

  it("falls back to test:all when there is no plain test script", async () => {
    const root = await repo({ "package.json": pkg({ scripts: { "test:all": "yarn workspaces run test" } }), "yarn.lock": "" });
    expect((await detectRepo(root)).overlay.checks?.map((check) => check.command)).toEqual(["yarn run test:all"]);
  });

  it("ignores the npm placeholder test script", async () => {
    const root = await repo({ "package.json": pkg({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) });
    expect((await detectRepo(root)).overlay.checks).toEqual([]);
  });

  it("treats a workspace root as one project and does not descend into its packages", async () => {
    const root = await repo({
      "package.json": pkg({ workspaces: ["packages/*"], scripts: { test: "yarn workspaces run test" } }),
      "yarn.lock": "",
      "packages/a/package.json": pkg({ scripts: { test: "jest" } }),
    });
    const { overlay, ecosystems } = await detectRepo(root);
    expect(ecosystems).toEqual(["node"]);
    expect(overlay.checks?.map((check) => check.command)).toEqual(["yarn run test"]);
  });
});

describe("detectRepo: full-stack layouts", () => {
  it("treats a multi-module Gradle build as one project, not one per module", async () => {
    const root = await repo({
      "settings.gradle": "include 'common', 'kernel'",
      "build.gradle": "",
      gradlew: "#!/bin/sh",
      "gradlew.bat": "@echo off",
      "common/build.gradle": "",
      "kernel/build.gradle": "",
      "kernel/gradlew": "#!/bin/sh",
    });
    const { overlay, ecosystems } = await detectRepo(root);
    expect(ecosystems).toEqual(["gradle"]);
    expect(overlay.checks?.map((check) => check.command)).toEqual([process.platform === "win32" ? "gradlew test" : "./gradlew test"]);
  });

  it("still finds other ecosystems in sub-folders of a multi-module build", async () => {
    const root = await repo({
      "settings.gradle": "include 'core'",
      "build.gradle": "",
      "core/build.gradle": "",
      "web/package.json": pkg({ scripts: { test: "vitest run" }, devDependencies: { vitest: "^1" } }),
      "web/package-lock.json": "{}",
    });
    const { overlay, ecosystems } = await detectRepo(root);
    expect(ecosystems.sort()).toEqual(["gradle", "node:web"]);
    expect(overlay.checks?.map((check) => check.name).sort()).toEqual(["gradle-test", "vitest"]);
  });

  it("keeps independent Gradle projects separate when there is no shared settings file", async () => {
    const root = await repo({ "svc-a/build.gradle": "", "svc-b/build.gradle": "" });
    expect((await detectRepo(root)).ecosystems.sort()).toEqual(["gradle:svc-a", "gradle:svc-b"]);
  });

  it("treats a Maven parent with modules, and a Cargo workspace, as one project each", async () => {
    const maven = await repo({ "pom.xml": "<project><modules><module>a</module></modules></project>", "a/pom.xml": "<project/>" });
    expect((await detectRepo(maven)).ecosystems).toEqual(["maven"]);
    const cargo = await repo({ "Cargo.toml": "[workspace]\nmembers = [\"x\"]", "x/Cargo.toml": "[package]\nname=\"x\"" });
    expect((await detectRepo(cargo)).ecosystems).toEqual(["rust"]);
  });

  it("scopes each sub-folder's checks and install to that folder", async () => {
    const root = await repo({
      "web/package.json": pkg({ scripts: { test: "vitest run" }, devDependencies: { vitest: "^1" } }),
      "web/package-lock.json": "{}",
      "api/pyproject.toml": "[tool.pytest.ini_options]\n",
      "svc/go.mod": "module svc\n",
    });
    const { overlay, ecosystems } = await detectRepo(root);
    expect(ecosystems.sort()).toEqual(["go:svc", "node:web", "python:api"]);
    const byName = Object.fromEntries((overlay.checks ?? []).map((check) => [check.name, check]));
    expect(byName.vitest.command).toBe('cd "web" && npx vitest related --run {files}');
    expect(byName.vitest.whenChanged).toBe("^web/.*\\.(ts|tsx|js|jsx|mjs|cjs)$");
    expect(byName.pytest.command).toBe('cd "api" && python -m pytest -q');
    expect(byName["go-test"].whenChanged).toBe("^svc/.*\\.go$");
    expect(overlay.installCommand).toBe('cd "web" && npm ci');
    expect(new RegExp(byName.vitest.whenChanged!).test("api/app.py")).toBe(false);
  });

  it("explains what to do when nothing is detected", async () => {
    const { notes, overlay } = await detectRepo(await repo({ "README.md": "hi" }));
    expect(overlay.checks).toEqual([]);
    expect(notes.join(" ")).toContain(".agent-workflow.yaml");
  });
});
