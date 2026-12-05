import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Several tests drive real git repositories, which is slow on Windows.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
