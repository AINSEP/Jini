import { readdirSync, readFileSync } from "node:fs";
import { defineConfig, mergeConfig } from "vitest/config";
import testSettings from "./vitest.config";

// The baseline stays explicitly unmeasured until a permitted run records package totals.
const gateDirectory = new URL("./coverage-gates/", import.meta.url);
const thresholds = Object.assign({}, ...readdirSync(gateDirectory).filter(name => name.endsWith(".json")).sort().map(name => {
  const gate = JSON.parse(readFileSync(new URL(name, gateDirectory), "utf8"));
  return name === "baseline.json" ? gate.thresholds : gate;
}));

// Environment rules, React dedupe and allowed folders come from vitest.config.ts, so that a test cannot
// pass there and fail here. Only what the coverage run measures belongs in this file.
// Same temp-root allowance as vitest.config.ts: the artifact tests import .mjs files built under os.tmpdir().
export default mergeConfig(testSettings, defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      all: true,
      include: ["src/payments-stripe/**"],
      exclude: ["src/**/__tests__/**"],
      thresholds,
    },
  },
}));
