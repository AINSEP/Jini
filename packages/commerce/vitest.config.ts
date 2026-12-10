import { configDefaults, defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, '**/dist/**'],
    environment: "jsdom",
    include: ['src/react/**/*.test.tsx'],
    setupFiles: ["./src/react/__tests__/setup.ts"],
  },
});
