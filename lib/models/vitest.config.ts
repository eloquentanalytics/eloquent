import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["test/_env-setup.ts"],
    environment: "node",
    globals: false,
  },
});
