import { redactSecrets } from "@jini-ai/core/redaction";
import type { EvalCaseResult } from "./runner.js";

interface ReportAnnotation { readonly type: string; readonly description?: string }
interface ReportResult {
  readonly annotations?: readonly ReportAnnotation[];
  readonly errors?: readonly { readonly message?: string }[];
}
interface ReportTest {
  readonly status?: string;
  readonly annotations?: readonly ReportAnnotation[];
  readonly results?: readonly ReportResult[];
}
interface ReportSuite {
  readonly suites?: readonly ReportSuite[];
  readonly specs?: readonly { readonly title: string; readonly tests?: readonly ReportTest[] }[];
}
export interface EvalReport { readonly suites?: readonly ReportSuite[] }
export interface EvalReportRow {
  readonly title: string;
  readonly status: "pass" | "fixme" | "skipped" | "FAIL";
  readonly failed: string;
  readonly incidents: string;
}

function reportRow(title: string, test: ReportTest): EvalReportRow {
  const last = test.results?.at(-1);
  const notes = [...(test.annotations ?? []), ...(last?.annotations ?? [])];
  const fixme = notes.find((note) => note.type === "fixme");
  const status = rowStatus(test, fixme);
  const incidents = notes.filter((note) => note.type === "incidents").map((note) => note.description).join(" ");
  return {
    title, status, incidents: incidents || "none",
    failed: status === "FAIL" ? failureDetail(notes, last) : fixme?.description ?? "",
  };
}

function failureDetail(notes: readonly ReportAnnotation[], last: ReportResult | undefined): string {
  const check = notes.findLast((note) => note.type === "saved-state");
  const errors = last?.errors ?? [];
  const firstLine = errors.map((entry) => entry.message ?? "").join(" ").split("\n")[0];
  return `${check?.description ?? "setup"}: ${firstLine ?? ""}`;
}

function rowStatus(test: ReportTest, fixme: ReportAnnotation | undefined): EvalReportRow["status"] {
  // A known failure annotation takes precedence over the runner reporting a skip.
  if (fixme) return "fixme";
  if (test.status === "expected") return "pass";
  if (test.status === "skipped") return "skipped";
  return "FAIL";
}

function suiteRows(suite: ReportSuite): EvalReportRow[] {
  return [
    ...(suite.suites ?? []).flatMap(suiteRows),
    ...(suite.specs ?? []).flatMap((spec) => (spec.tests ?? []).map((test) => reportRow(spec.title, test))),
  ];
}

function cell(value: string): string {
  return value.replace(/\x1b\[[0-9;]*m/g, "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim().slice(0, 300);
}

export function summarizeEvalReport({
  report, title, model, reportPath,
}: {
  report: EvalReport | undefined;
  title: string;
  model?: string;
  reportPath?: string;
}): { markdown: string; ok: boolean; rows: readonly EvalReportRow[] } {
  // A missing report and an empty report are both failed runs, with distinct diagnostics.
  if (!report) {
    const location = reportPath ? ` at \`${reportPath}\`` : "";
    return { markdown: redactSecrets({ input: `## ${title}\n\nNo test JSON report${location}: the suite did not run.\n` }), ok: false, rows: [] };
  }
  const rows = (report.suites ?? []).flatMap(suiteRows);
  return formatEvalRows({ rows, title, model });
}

function formatEvalRows({ rows: raw, title, model }: { rows: readonly EvalReportRow[]; title: string; model?: string | undefined }) {
  const rows = raw.map(row => ({
    ...row, title: redactSecrets({ input: row.title }), failed: redactSecrets({ input: row.failed }),
    incidents: redactSecrets({ input: row.incidents }),
  }));
  const passed = rows.filter((row) => row.status === "pass").length;
  const heading = redactSecrets({ input: model ? `${title} (${model})` : title });
  const markdown = [
    `## ${heading}\n\n${passed}/${rows.length} passed.\n`,
    "| Scenario | Result | Saved-state check that failed | Incident ids seen |",
    "|---|---|---|---|",
    ...rows.map((row) => `| ${cell(row.title)} | ${row.status} | ${cell(row.failed)} | ${cell(row.incidents)} |`),
    "",
  ].join("\n");
  return { markdown, ok: rows.length > 0 && rows.every((row) => row.status !== "FAIL"), rows };
}

/** Produce a report from the case runner's results. */
export function summarizeEvalCases({ results, title }: { results: readonly EvalCaseResult[]; title: string }) {
  const statuses = { passed: "pass", failed: "FAIL", "timed-out": "FAIL", skipped: "skipped" } as const;
  return formatEvalRows({ title, rows: results.map(result => ({
    title: result.id, status: statuses[result.status], failed: result.errors.join("\n"), incidents: "none",
  })) });
}
