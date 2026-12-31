import { agentHandle } from "@jini-ai/core/agent-handles";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { HistoryTab } from "../index.js";

describe("HistoryTab", () => {
  it("renders a heading and real empty state with the supplied publish link and stable handles", () => {
    const html = renderToStaticMarkup(<HistoryTab
      classes={{ tab: "deployment-tab", card: "card", empty: "deployment-empty", mark: "deployment-empty-mark", title: "deployment-empty-title", body: "deployment-empty-body", secondaryButton: "btn-secondary" }}
      useAdminLocaleHook={() => "en"}
      t={({ key }) => key}
      historyIcon={<svg data-history-icon="fixture" />}
      publishHref="/fixture/publish?tab=export"
      agentHandle={agentHandle}
    />);
    expect(html).toContain('<h2 class="deployment-empty-title">Publishing history</h2>');
    expect(html).not.toMatch(/<(?:table|tr|li)(?:\s|>)/);
    expect(html).toContain('data-agent-element="deployment-history-empty"');
    expect(html).toContain('data-agent-label="Publishing history is unavailable."');
    expect(html).toContain('<p class="deployment-empty-body">Publishing history is unavailable.</p>');
    expect(html).toContain('data-agent-element="deployment-history-publish-link"');
    expect(html).toContain('href="/fixture/publish?tab=export"');
    expect(html).toContain('<span class="deployment-empty-mark"><svg data-history-icon="fixture"></svg></span>');
  });
});

it("history, success and a failed run use the bound layout roles", () => {
  for (const host of ['host-a', 'host-b']) {
    const classes = { tab: `${host}-tab`, card: `${host}-card`, empty: `${host}-empty`, mark: `${host}-mark`, title: `${host}-title`, body: `${host}-body`, secondaryButton: `${host}-button` };
    const html = renderToStaticMarkup(<HistoryTab classes={classes} useAdminLocaleHook={() => 'en'} t={({ key }) => key} historyIcon="+" publishHref="/publish" agentHandle={agentHandle} />);
    for (const token of Object.values(classes)) expect(html).toContain(`class="${token}"`);
    expect(html).toContain('href="/publish"');
    expect(html).toContain('Publishing history is unavailable.');
  }
});

describe("host-supplied history", () => {
  const props = {
    classes: { tab: "tab", card: "card", empty: "empty", mark: "mark", title: "title", body: "body", secondaryButton: "button" },
    useAdminLocaleHook: () => "en",
    t: ({ key }: { key: string }) => key,
    historyIcon: "+",
    publishHref: "/publish",
    agentHandle,
  };

  it("reports no deploys when the host has returned an empty history", () => {
    const html = renderToStaticMarkup(<HistoryTab {...props} runs={[]} />);
    expect(html).toContain('No deploys yet');
    expect(html).not.toContain('Publishing history is unavailable.');
  });

  it("shows each run's time in the viewer's zone and keeps the stored instant for machines", () => {
    const runs = [
      { target: "host", projectName: "Site", url: "", reachable: true, status: "ready", publishedAt: "2026-01-02T01:30:07.512Z", triggeredBy: "admin_ui" },
    ] as const;
    const html = renderToStaticMarkup(<HistoryTab {...props} runs={runs} viewerTimeZone="America/Los_Angeles" />);
    expect(html).toContain('<time dateTime="2026-01-02T01:30:07.512Z">2026-01-01 17:30</time>');
  });

  it("shows newest first and only links runs with a URL", () => {
    const runs = [
      { target: "host", projectName: "Published site", url: "https://example.test/site", reachable: true, status: "ready", publishedAt: "2026-01-01T00:00:00Z", triggeredBy: "admin_ui" },
      { kind: "deploy", target: "host", projectName: "Pending site", url: "", reachable: false, status: "started", publishedAt: "2026-01-02T00:00:00Z", triggeredBy: "agent_tool" },
    ] as const;
    const html = renderToStaticMarkup(<HistoryTab {...props} runs={runs} />);
    expect(html).toMatch(/Pending site.*Accepted.*Published site.*Reachable/);
    expect(html.match(/<a href=/g)).toHaveLength(1);
    expect(html).toContain('href="https://example.test/site"');
    expect(html).toMatch(/<li style="overflow-wrap:anywhere"><h3>Published site<\/h3>/);
    expect(runs[0].projectName).toBe("Published site");
  });

  it("renders a sorted, safe history without newer URL or array methods", () => {
    const runs = [
      { target: "host", projectName: "Older", url: "https://example.test/live", reachable: true, status: "ready", publishedAt: "2026-01-01T00:00:00Z", triggeredBy: "admin_ui" },
      { target: "host", projectName: "Newer", url: "invalid", reachable: false, status: "started", publishedAt: "2026-01-02T00:00:00Z", triggeredBy: "agent_tool" },
    ] as const;
    Object.defineProperty(runs, "toSorted", { value: undefined });
    const parse = vi.spyOn(URL, "parse").mockImplementation(() => { throw new Error("URL.parse unavailable"); });
    try {
      const html = renderToStaticMarkup(<HistoryTab {...props} runs={runs} />);
      expect(html).toMatch(/Newer.*Older/);
      expect(html).toContain('href="https://example.test/live"');
      expect(html).not.toContain('href="invalid"');
      expect(runs[0].projectName).toBe("Older");
    } finally {
      parse.mockRestore();
    }
  });

  it("announces the host's loading and error states", () => {
    expect(renderToStaticMarkup(<HistoryTab {...props} loading />)).toContain('role="status"');
    expect(renderToStaticMarkup(<HistoryTab {...props} error="History unavailable" />)).toMatch(/role="alert"[^>]*>History unavailable/);
  });
});
