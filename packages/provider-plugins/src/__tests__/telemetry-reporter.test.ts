import { expect, it } from "vitest";
import type { ProviderTelemetryReport } from "../telemetry-reporter.js";
import { createProviderTelemetryReporter as rawReporter } from "../telemetry-reporter.js";
import { describeTelemetryFailure } from "./observability-host.js";
/** The host binds diagnostics' failure classifier; these tests bind the real one the same way. */
const createProviderTelemetryReporter = (required: { endpoint: string }, options?: Parameters<typeof rawReporter>[1]) => rawReporter({ ...required, describeTelemetryFailure }, options);

it.each(["", "not-a-dsn"])("the telemetry reporter labels malformed endpoint %j without exposing it", dsn => {
  const reports: ProviderTelemetryReport[] = [];
  const logs: string[] = [];
  const reporter = createProviderTelemetryReporter({ endpoint: dsn }, {
    reportTelemetry: report => { reports.push(report); }, info: message => { logs.push(message); },
  });
  reporter.result({ phase: "export", outcome: "ok" });
  reporter.initialized({ message: "Sentry reporting" });
  expect(reports).toEqual([{ phase: "export", outcome: "ok", host: "invalid-endpoint" }]);
  expect(logs).toEqual(["observability: Sentry reporting to invalid-endpoint"]);
});
