import path from "node:path";
import { describe, expect, it } from "vitest";
import { findNodeBin, resolveNodeEnv } from "../src/tools/nodeEnv.js";
import type { NodeEnvDeps } from "../src/tools/nodeEnv.js";

const installed = ["v14.21.3", "v16.14.0", "v16.14.2", "v18.20.0"];

const deps = (overrides: Partial<NodeEnvDeps> = {}): NodeEnvDeps => ({
  platform: "win32",
  env: { NVM_HOME: "C:\\nvm", Path: "C:\\tools" },
  home: "C:\\Users\\dev",
  currentVersion: "v22.1.0",
  readDir: () => installed,
  exists: () => true,
  ...overrides,
});

describe("resolveNodeEnv", () => {
  it("prepends the pinned Node's folder to PATH, keeping the machine's Node untouched", () => {
    const { env, note } = resolveNodeEnv("16.14.2", deps());
    expect(env.Path).toBe(`${path.join("C:\\nvm", "v16.14.2", "")}${path.delimiter}C:\\tools`);
    expect(note).toContain("16.14.2");
  });

  it("changes nothing when the current Node already satisfies the pin", () => {
    const current = deps({ currentVersion: "v16.14.2" });
    expect(resolveNodeEnv("16.14.2", current)).toEqual({ env: current.env });
    expect(resolveNodeEnv(undefined, current)).toEqual({ env: current.env });
  });

  it("warns instead of failing when the pinned Node is not installed", () => {
    const { env, note } = resolveNodeEnv("12.0.0", deps());
    expect(env.Path).toBe("C:\\tools");
    expect(note).toContain("not installed");
  });
});

describe("findNodeBin", () => {
  it("resolves a partial version to the newest installed match", () => {
    expect(findNodeBin("16", deps())).toBe(path.join("C:\\nvm", "v16.14.2", ""));
  });

  it("requires node itself to exist in the folder", () => {
    expect(findNodeBin("16", deps({ exists: () => false }))).toBeUndefined();
  });

  it("looks in the nvm and fnm layouts on Linux and macOS", () => {
    const linux = deps({ platform: "linux", env: {}, home: "/home/dev", readDir: (dir) => (dir.includes(".nvm") ? ["v18.20.0"] : []) });
    expect(findNodeBin("18", linux)).toBe(path.join("/home/dev", ".nvm", "versions", "node", "v18.20.0", "bin"));
  });
});
