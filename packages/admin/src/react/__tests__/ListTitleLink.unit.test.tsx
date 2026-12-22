// @vitest-environment jsdom
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ListTitleLink } from "../components/ListTitleLink.js";
import { AdminKitProvider } from "../kit.js";
import { fakeAdminKit } from "../testing-kit.js";

afterEach(cleanup);

function renderTitle(title: string) {
  const kit = fakeAdminKit();
  const wrapper = ({ children }: { children: ReactNode }) => <AdminKitProvider kit={kit}>{children}</AdminKitProvider>;
  return render(<ListTitleLink title={title} untitled="Untitled" href="/edit" />, { wrapper });
}

it("cuts a long title and shows it in full when the link gets keyboard focus", () => {
  const title = "A very long title that will not fit in a list row";
  renderTitle(title);
  const link = screen.getByRole("link", { name: title });
  expect(link.textContent).toBe("A very long title th…");
  fireEvent.focus(link);
  expect(screen.getByText(title)).toBeTruthy();
  fireEvent.keyDown(link, { key: "Escape" });
  expect(screen.queryByText(title)).toBeNull();
});

it("shows a short title whole and names a blank one", () => {
  renderTitle("Short");
  expect(screen.getByRole("link").textContent).toBe("Short");
  cleanup();
  renderTitle("   ");
  expect(screen.getByRole("link").textContent).toBe("Untitled");
});
