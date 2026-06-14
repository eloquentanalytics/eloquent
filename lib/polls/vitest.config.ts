import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      // eloquentsurfaces is a workspace package with no built dist/ in
      // node_modules.  Point Vitest's module resolver directly at the
      // TypeScript source so vi.mock() intercepts can take effect before any
      // real network/Postgres code loads.
      "eloquentsurfaces/hono": path.resolve(
        __dirname,
        "node_modules/eloquentsurfaces/src/adapters/hono.ts"
      ),
      "eloquentsurfaces/auth": path.resolve(
        __dirname,
        "node_modules/eloquentsurfaces/src/auth/index.ts"
      ),
      "eloquentsurfaces": path.resolve(
        __dirname,
        "node_modules/eloquentsurfaces/src/index.ts"
      ),
    },
  },
  test: {
    globals: true,
    exclude: ["**/node_modules/**", "**/dist/**", "**/tests/e2e/**"],
    testTimeout: 10000, // Increase timeout for tests with initialization overhead
  },
});
