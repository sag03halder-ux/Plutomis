import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/tests/**/*.test.ts"],
    environment: "node",
    globals: true,
    testTimeout: 30000,
    // a beforeAll that imports the service graph and seeds a real database can take more than the 10 s default hook limit on a loaded machine
    hookTimeout: 120000,
  },
});