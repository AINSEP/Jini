// @vitest-environment jsdom
import { render, screen } from "../../../__tests__/fetch-query-support.js";
import { describe, expect, it } from "vitest";

import { Analytics } from "../Analytics.js";
import type { AnalyticsController } from "../hooks/use-analytics.hooks.js";

const BEACON_HINT = /once the site beacon starts sending traffic/i;

function renderEmpty(tracking?: AnalyticsController["tracking"]) {
  render(<Analytics useAnalyticsHook={() => ({ hits: [], error: null, tracking, t: ({ key }: { key: string }) => key })} />);
}

describe("Analytics — tracking state", () => {
  it("keeps the beacon hint when the host says nothing about tracking", () => {
    renderEmpty();
    expect(screen.getByText(BEACON_HINT)).toBeInTheDocument();
  });

  it("says visits are being recorded when tracking is active", () => {
    renderEmpty({ active: true, setupHref: "/settings/tracking" });
    expect(screen.getByText(/visits are being recorded/i)).toBeInTheDocument();
    expect(screen.queryByText(BEACON_HINT)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Turn on tracking" })).not.toBeInTheDocument();
  });

  it("says visits are not being recorded yet and links to the setup page when given one", () => {
    renderEmpty({ active: false, setupHref: "/settings/tracking" });
    expect(screen.getByText(/visits are not being recorded yet/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Turn on tracking" })).toHaveAttribute("href", "/settings/tracking");
    expect(screen.queryByText(BEACON_HINT)).not.toBeInTheDocument();
  });
});
