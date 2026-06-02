import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "tests/unit/**/*.test.ts",
      "tests/contract/**/*.test.ts",
      "tests/mocked/**/*.test.ts",
      "tests/snapshot/**/*.test.ts",
      "tests/property/**/*.test.ts",
      "tests/openai-sdk/**/*.test.ts",
    ],
    exclude: [
      "**/node_modules/**",
      "tests/mocked/helpers/**",
    ],
  },
});
