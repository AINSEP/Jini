// @vitest-environment jsdom
import { render, screen, testAdminKit, within } from "../../../__tests__/fetch-query-support.js";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { Observability, type ObservabilityProps } from "../Observability.js";
import { useObservabilityTab } from "../hooks/use-observability-tab.hooks.js";
import type { ObservabilityStatusController } from "../hooks/use-observability-status.hooks.js";

const t = (key: string) => key;
const at = "2026-10-15T00:00:00.000Z";

function setup(status: Partial<ObservabilityStatusController> = {}) {
  const navigate = vi.fn();
  const readToolGaps = vi.fn(async () => ({ entries: [] }));
  const useRecentServerErrorsHook = vi.fn<ObservabilityProps["useRecentServerErrorsHook"]>(() => ({
    rows: [], logs: { entries: [], matched: 0, buffered: 0, truncated: false, capturing: true },
    loading: false, error: null, refresh: () => {},
    clipboard: { copyText: async () => false }, t,
  }));
  const props: ObservabilityProps = {
    productName: "Orchard", useObservabilityStatusHook: () => ({ status: null, error: null, locale: "en", t, ...status }),
    useRecentServerErrorsHook, useRecentErrorItemHook: () => { throw new Error("No recent error row expected"); },
    useQueriesTabHook: () => ({ visible: false, readOnly: true }),
    QueryCachePanel: () => <p>Live cache entries</p>, readToolGaps,
    useAdminThemeBoundaryHook: () => ({ "data-theme": "dark" }),
    useObservabilityTabHook: (args) => useObservabilityTab({
      ...args, useTabbedDialogHook: testAdminKit.hooks.useTabbedDialog, useAdminKitValuesHook: () => testAdminKit.values, navigate,
    }),
    useAdminKitValuesHook: () => testAdminKit.values,
    layoutClassNames: {
      page: "host-page", header: "host-header", headerText: "host-header-text",
      kicker: "host-kicker", title: "host-title", description: "host-description", section: "host-section",
    },
  };
  return { props, navigate, readToolGaps, useRecentServerErrorsHook };
}

it("distinguishes checking, failure and disabled status without offering an unauthorized diagnostic", () => {
  const { props, useRecentServerErrorsHook, readToolGaps } = setup();
  const { rerender } = render(<Observability {...props} />);
  expect(screen.getByRole("heading", { name: "Observability" })).toHaveClass("host-title");
  expect(screen.getByRole("status")).toHaveTextContent("Checking current status…");
  const details = screen.getByText("Details", { selector: "summary" }).closest("details")!;
  expect(details).not.toHaveAttribute("open");
  expect(details).toHaveTextContent("OpenTelemetry is the open standard");
  expect(screen.getByRole("link", { name: "Read the OpenTelemetry documentation" }))
    .toHaveAttribute("href", "https://opentelemetry.io/docs/");
  expect(screen.getByRole("region", { name: "Observability Overview" }).closest(".host-section")).toHaveAttribute("data-theme", "dark");
  expect(screen.queryByRole("button", { name: "Run self-test" })).toBeNull();

  rerender(<Observability {...props} useObservabilityStatusHook={() => ({
    status: null, error: "Status request denied", locale: "en", t,
  })} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Status request denied");
  expect(screen.queryByText("Checking current status…")).toBeNull();

  rerender(<Observability {...props} useObservabilityStatusHook={() => ({
    status: { enabled: false, serviceName: null, canRunSelfTest: false }, error: null, locale: "en", t,
  })} />);
  expect(screen.getByRole("status")).toHaveTextContent("OpenTelemetry is OFF (the default) — nothing is being recorded.");
  expect(screen.getByRole("status")).toHaveTextContent("Orchard is running its safe, no-op default");
  expect(screen.queryByRole("button", { name: "Run self-test" })).toBeNull();
  expect(useRecentServerErrorsHook.mock.calls).toEqual([]);
  expect(readToolGaps.mock.calls).toEqual([]);
});

it("shows each provider's own delivery evidence, forwards refresh/self-test clicks and shows each self-test check", async () => {
  const user = userEvent.setup();
  const runSelfTest = vi.fn(async () => {});
  const refresh = vi.fn();
  const lastExport = { phase: "export" as const, outcome: "failed" as const, host: "collector.test", at };
  const { props } = setup({
    status: { enabled: true, serviceName: "orchard-api", canRunSelfTest: true, providers: [
      { providerId: "off", exportEnabled: false, lastExport: { ...lastExport, errorClass: "hidden" }, lastShutdown: null },
      { providerId: "waiting", lastExport: null, lastShutdown: null },
      { providerId: "ok", lastExport: { ...lastExport, outcome: "ok" }, lastShutdown: null },
      { providerId: "retrying", lastExport: { ...lastExport, errorClass: "Transport", statusCode: 503 }, lastShutdown: null },
      { providerId: "denied", lastExport: { ...lastExport, errorClass: "CollectorDenied" }, lastShutdown: null },
    ] },
    runSelfTest, refresh,
    selfTestResult: { errorId: "ERR-1111-2222-3333-4444", saved: "pass", readBack: "pass", secretMasked: "fail", emailMasked: "not_checked" },
  });
  render(<Observability {...props} />);
  expect(screen.getByText('Reporting under the service name "orchard-api".')).toBeVisible();
  expect(screen.getByText("OpenTelemetry is ON — traces are being recorded.")).toBeVisible();
  expect(screen.getByText("off: Export disabled in this runtime")).toBeVisible();
  expect(screen.getByText("waiting: No export result yet")).toBeVisible();
  const ok = screen.getByText(/^ok:/).closest("p")!;
  expect(ok).toHaveTextContent("Last export succeeded");
  expect(ok.querySelector("time")).toHaveAttribute("datetime", at);
  expect(screen.getByText(/^retrying:/)).toHaveTextContent(/Last export failed.*\(Transport, HTTP 503\)$/);
  expect(screen.getByText(/^denied:/)).toHaveTextContent(/Last export failed.*\(CollectorDenied\)$/);
  expect(screen.getByText("ERR-1111-2222-3333-4444")).toBeVisible();
  expect(screen.getAllByRole("listitem").map(item => item.textContent)).toEqual(expect.arrayContaining([
    "Error saved: Passed", "Read back by its ID: Passed", "Made-up secret masked: Failed", "Made-up email masked: Not checked",
  ]));
  expect(screen.getByText("Nothing was sent outside this server.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Run self-test" }));
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  expect(runSelfTest.mock.calls).toEqual([[]]);
  expect(refresh).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "click" }));
});

it("shows pending and empty diagnostic feedback, then hides the action if the host supplies no sender", async () => {
  const user = userEvent.setup();
  const runSelfTest = vi.fn(async () => {});
  const status = { enabled: true, serviceName: "orchard-api", canRunSelfTest: true };
  const { props } = setup({ status, runSelfTest, runningSelfTest: true });
  const { rerender } = render(<Observability {...props} />);
  const pending = screen.getByRole("button", { name: "Running self-test…" });
  expect(pending).toBeDisabled();
  await user.click(pending);
  expect(runSelfTest.mock.calls).toEqual([]);
  expect(screen.queryByText("Nothing was sent outside this server.")).toBeNull();

  rerender(<Observability {...props} useObservabilityStatusHook={() => ({
    status, error: null, t, locale: "en", selfTestError: "Diagnostic access revoked",
  })} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Diagnostic access revoked");
  expect(screen.queryByRole("button", { name: /self-test/i })).toBeNull();
});

it("mounts only the selected tab and forwards tab navigation with its own subtitle", async () => {
  const user = userEvent.setup();
  const { props, navigate, readToolGaps, useRecentServerErrorsHook } = setup();
  render(<Observability {...props} tabId="providers" />);
  expect(screen.getByRole("note")).toHaveTextContent("No provider connected yet");
  expect(screen.getByRole("note")).toHaveTextContent("Orchard does not fetch, configure, or send data to any provider yet.");
  // Providers is now part of the Overview; its old link lands there.
  expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("tab", { name: "Queries" })).toBeNull();
  expect(useRecentServerErrorsHook.mock.calls).toEqual([]);
  expect(readToolGaps.mock.calls).toEqual([]);

  await user.click(screen.getByRole("tab", { name: "Errors and crashes" }));
  expect(within(screen.getByRole("region", { name: "Recent server errors" })).getByRole("status")).toHaveTextContent("No errors recorded.");
  expect(screen.getByText("How each launch ended, and the newest errors the server logged.")).toHaveClass("host-description");
  expect(readToolGaps.mock.calls).toEqual([]);

  await user.click(screen.getByRole("tab", { name: "AI" }));
  expect(await screen.findByText("No tool gaps recorded.")).toBeVisible();
  expect(readToolGaps.mock.calls).toEqual([[]]);
  expect(navigate.mock.calls).toEqual([
    [{ routePath: "/observability?tab=errors" }, { replace: true }],
    [{ routePath: "/observability?tab=ai" }, { replace: true }],
  ]);
});

it("exposes the default Queries panel only when allowed, preserving its read-only state", async () => {
  const user = userEvent.setup();
  const { props } = setup();
  // The panel fixture reports the theme it actually received.
  const Cache: ObservabilityProps["QueryCachePanel"] = ({ theme }) => <p>Cache theme: {theme}</p>;
  render(<Observability {...props} useQueriesTabHook={() => ({ visible: true, readOnly: true })} QueryCachePanel={Cache} />);
  expect(screen.queryByText("Cache theme: light")).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Database" }));
  const queries = screen.getByRole("region", { name: "Queries" });
  const content = within(queries).getByText("Cache theme: light");
  expect(content.closest("[inert]")).not.toBeNull();
  expect(within(queries).getByText("Live cache overview. Interaction is disabled in production.")).toBeVisible();
});

it("does not promise query timings on the Database tab without trace reads", () => {
  const { props } = setup();
  render(<Observability {...props} tabId="database" useQueriesTabHook={() => ({ visible: true, readOnly: true })} />);
  expect(screen.getByText("A live view of the app’s queries.")).toHaveClass("host-description");
  expect(screen.queryByText("How long database queries take, slowest first.")).toBeNull();
});

it("passes readOnly and the page translator to a host-supplied Queries panel", () => {
  const { props } = setup({ t: (key) => `host:${key}` });
  render(<Observability {...props} tabId="queries" useQueriesTabHook={() => ({ visible: true, readOnly: false })}
    QueriesPanelComponent={({ readOnly, t: translate }) => <p>{translate(readOnly ? "Read only" : "Can edit")}</p>} />);
  expect(screen.getByText("host:Can edit")).toBeVisible();
  expect(screen.queryByText("Live cache entries")).toBeNull();
});

it("lets the shell choose a tab when the host has no active selection and forwards later selections", async () => {
  const { props } = setup();
  const onTabChange = vi.fn();
  render(<Observability {...props} useObservabilityTabHook={() => ({
    activeTabId: undefined, subtitle: "Choose an operations view", onTabChange,
  })} />);
  expect(screen.getByRole("region", { name: "Observability Overview" })).toBeVisible();
  expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByText("Choose an operations view")).toHaveClass("host-description");
  await userEvent.setup().click(screen.getByRole("tab", { name: "Errors and crashes" }));
  expect(onTabChange.mock.calls).toEqual([[{ nextTabId: "errors" }]]);
  expect(screen.getByRole("region", { name: "Recent server errors" })).toBeVisible();
});

it("places a host's tabs where asked and skips one that repeats a built-in id", () => {
  const { props } = setup();
  const tab = { icon: null, title: "Observability", subtitle: "", panel: <p>Host panel</p> };
  render(<Observability {...props} extraTabs={[
    { ...tab, id: "costs", label: "Costs", before: "ai" },
    { ...tab, id: "overview", label: "Copy" },
    { ...tab, id: "audit", label: "Audit" },
  ]} />);
  expect(screen.getAllByRole("tab").map((element) => element.textContent)).toEqual(
    ["Overview", "Costs", "AI", "Errors and crashes", "Audit"],
  );
});

it("leaves out hidden tabs and lets a host tab take a hidden id and its place", () => {
  const { props, readToolGaps } = setup();
  render(<Observability {...props} hiddenTabs={["ai"]} extraTabs={[
    { id: "ai", label: "Our AI", icon: null, title: "Observability", subtitle: "", panel: <p>Host panel</p>, before: "errors" },
  ]} />);
  expect(screen.getAllByRole("tab").map((element) => element.textContent)).toEqual(["Overview", "Our AI", "Errors and crashes"]);
  expect(readToolGaps.mock.calls).toEqual([]);
});

it("starts each timing tab with its own kind filter", async () => {
  const user = userEvent.setup();
  const { props } = setup();
  const row = { count: 1, failed: 0, p50Ms: 1, p90Ms: 1, p95Ms: 1, p99Ms: 1, maxMs: 1, totalMs: 1, lastSeenAt: 1 };
  const readSpeed: NonNullable<ObservabilityProps["readSpeed"]> = {
    readTimings: async ({ kinds } = {}) => {
      const kind = kinds?.[0] ?? "page";
      return { truncated: false, rows: [{ ...row, kind, name: `${kind} work` }] };
    },
    readExamples: async () => [],
  };
  render(<Observability {...props} readSpeed={readSpeed} />);
  await user.click(screen.getByRole("tab", { name: "Pages" }));
  await screen.findByRole("button", { name: "page work" });
  await user.selectOptions(within(screen.getByRole("region", { name: "Pages" })).getByRole("combobox"), "page");

  await user.click(screen.getByRole("tab", { name: "AI" }));
  expect(await screen.findByRole("button", { name: "turn work" })).toBeVisible();
  expect(within(screen.getByRole("region", { name: "AI" })).getByRole("combobox")).toHaveValue("");
});

it("keeps the screen mounted when the locale changes", () => {
  const { props } = setup();
  const statusIn = (locale: string) => () => ({ status: null, error: null, locale, t });
  const view = render(<Observability {...props} useObservabilityStatusHook={statusIn("en")} />);
  const overview = screen.getByRole("region", { name: "Observability Overview" });

  view.rerender(<Observability {...props} useObservabilityStatusHook={statusIn("fr")} />);

  expect(screen.getByRole("region", { name: "Observability Overview" })).toBe(overview);
});
