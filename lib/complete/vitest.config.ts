import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "test/unit/**/*.test.ts",
      "test/contract/**/*.test.ts",
      "test/mocked/**/*.test.ts",
      "test/snapshot/**/*.test.ts",
      "test/property/**/*.test.ts",
      "test/openai-sdk/**/*.test.ts",
    ],
    exclude: [
      "**/node_modules/**",
      "test/mocked/helpers/**",
    ],
  },
});
