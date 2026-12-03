// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SitesSidebarNav, type SitesSidebarNavList, type SitesSidebarNavProps } from "../SitesSidebarNav.js";
import { useSitesSidebarNav } from "../../hooks/use-sites-sidebar-nav.hooks.js";

const groups = [{ label: "Manage", items: [
  { id: "sites", label: "Sites", href: "/admin/sites" }, { id: "posts", label: "Posts", href: "/admin/posts" },
] }];
const SidebarNav: SitesSidebarNavList = ({ groups, soonLabel }) => (
  <nav id="admin-sidebar" aria-label={soonLabel}>
    {groups.flatMap(group => group.items.map(item => (
      <a key={item.id} className="cms-item" href={item.href}><span>{item.label}</span></a>
    )))}
  </nav>
);
const port = { listSites: vi.fn(async () => { throw new Error("Snapshot adapter owns reads"); }) };
const translateNavLabel = ({ locale, key }: { locale: string; key: string }) =>
  locale === "fr" && key === "Sites ({siteName})" ? "Sites de {siteName} !" : key;

afterEach(() => { vi.unstubAllGlobals(); });

it("uses native element widths and window resize when ResizeObserver is unavailable", () => {
  vi.stubGlobal("ResizeObserver", undefined);
  const { unmount } = render(<SitesSidebarNav groups={groups} locale="en" SidebarNav={SidebarNav} port={port}
    useSitesSnapshot={() => ({ data: { currentSite: { name: "Long site name" } } })}
    translateNavLabel={translateNavLabel} useSidebar={() => ({ collapsed: false })}
    useSitesSidebarNavHook={useSitesSidebarNav} />);
  const sites = screen.getByRole("link", { name: "Sites (Long site name)" });
  const name = sites.querySelector<HTMLElement>(".jini-sites-name")!;
  expect(name.textContent).toBe("Long site name");
  expect(name.hasAttribute("title")).toBe(false);
  let width = 180;
  const readWidth = vi.fn(() => width);
  Object.defineProperties(name, {
    scrollWidth: { get: readWidth, configurable: true },
    clientWidth: { value: 90, configurable: true },
  });

  act(() => window.dispatchEvent(new Event("resize")));
  expect(name.getAttribute("title")).toBe("Long site name");
  width = 90;
  act(() => window.dispatchEvent(new Event("resize")));
  expect(name.hasAttribute("title")).toBe(false);
  unmount();
  expect(sites.hasAttribute("data-cms-sites-split")).toBe(false);
  const readsBeforeResize = readWidth.mock.calls.length;
  act(() => window.dispatchEvent(new Event("resize")));
  expect(readWidth).toHaveBeenCalledTimes(readsBeforeResize);
});

it("observes label resizes in a document without a window and disconnects on unmount", () => {
  const watchers = new Map<Element, () => void>();
  const disconnect = vi.fn();
  // Preserve the native subscription contract: only an observed element can deliver a resize.
  class LabelResizeObserver implements ResizeObserver {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) { watchers.set(target, () => this.callback([], this)); }
    unobserve(target: Element) { watchers.delete(target); }
    disconnect() { watchers.clear(); disconnect(); }
  }
  vi.stubGlobal("ResizeObserver", LabelResizeObserver);
  const detached = document.implementation.createHTMLDocument("Sidebar");
  expect(detached.defaultView).toBeNull();
  const host = detached.body.appendChild(detached.createElement("div"));
  let width = 60;
  const { unmount } = render(<SitesSidebarNav groups={groups} locale="en" SidebarNav={SidebarNav} port={port}
    useSitesSnapshot={() => ({ data: { currentSite: { name: "Observer site" } } })}
    translateNavLabel={translateNavLabel} useSidebar={() => ({ collapsed: false })}
    useSitesSidebarNavHook={useSitesSidebarNav}
    options={{ doc: detached, measure: () => ({ scrollWidth: width, clientWidth: 60 }) }} />,
  { container: host, baseElement: detached.body });
  // Accessibility-name computation itself needs a window; this document deliberately has none.
  const sites = host.querySelector<HTMLAnchorElement>('a.cms-item[href="/admin/sites"]')!;
  expect(sites.querySelector("span")?.textContent).toBe("Sites (Observer site)");
  const name = sites.querySelector<HTMLElement>(".jini-sites-name")!;
  expect(name.textContent).toBe("Observer site");
  expect([...watchers.keys()]).toEqual([name]);
  expect(name.hasAttribute("title")).toBe(false);

  width = 100;
  act(() => watchers.get(name)!());
  expect(name.getAttribute("title")).toBe("Observer site");
  width = 60;
  act(() => watchers.get(name)!());
  expect(name.hasAttribute("title")).toBe(false);
  const previousDisconnects = disconnect.mock.calls.length;
  unmount();
  expect(disconnect).toHaveBeenCalledTimes(previousDisconnects + 1);
  expect(watchers.size).toBe(0);
  expect(sites.hasAttribute("data-cms-sites-split")).toBe(false);
});

it("adds a hidden split label only to the Sites row and shows its tooltip only when the site name overflows", async () => {
  let overflow = true;
  const measure = vi.fn((element: HTMLElement) => ({ clientWidth: 60, scrollWidth: element.textContent === "Montreal" && overflow ? 90 : 60 }));
  const useSitesSnapshot = vi.fn(() => ({ data: { currentSite: { name: "Montreal" } } }));
  const props: SitesSidebarNavProps = { groups, locale: "fr", soonLabel: "Site navigation", SidebarNav, port, useSitesSnapshot,
    translateNavLabel, useSidebar: () => ({ collapsed: false }), useSitesSidebarNavHook: useSitesSidebarNav, options: { doc: document, measure } };
  const { unmount } = render(<SitesSidebarNav {...props} />);
  const nav = screen.getByRole("navigation", { name: "Site navigation" });
  const sites = within(nav).getByRole("link", { name: "Sites de Montreal !" });
  const posts = within(nav).getByRole("link", { name: "Posts" });
  expect(useSitesSnapshot).toHaveBeenLastCalledWith({ port }, { enabled: true });
  expect(sites.getAttribute("data-cms-sites-split")).toBe("");
  expect(posts.hasAttribute("data-cms-sites-split")).toBe(false);
  const split = sites.querySelector(".jini-sites-label");
  expect(split?.getAttribute("aria-hidden")).toBe("true");
  expect(split?.textContent).toBe("Sites de Montreal !");
  const name = within(sites).getByTitle("Montreal");
  expect(name.textContent).toBe("Montreal");
  overflow = false;
  act(() => { window.dispatchEvent(new Event("resize")); });
  expect(name.hasAttribute("title")).toBe(false);
  const replacement = sites.cloneNode(false) as HTMLElement;
  sites.replaceWith(replacement);
  await waitFor(() => expect(replacement.querySelector(".jini-sites-name")?.textContent).toBe("Montreal"));
  expect(sites.hasAttribute("data-cms-sites-split")).toBe(false);
  // Restore React's original row so its normal unmount owns removal again.
  replacement.replaceWith(sites);
  await waitFor(() => expect(sites.getAttribute("data-cms-sites-split")).toBe(""));
  unmount();
  expect(sites.hasAttribute("data-cms-sites-split")).toBe(false);
});

it("leaves the plain nav label without a snapshot and disables reads when the Sites row is absent", () => {
  const useSitesSnapshot = vi.fn(() => ({}));
  const props: SitesSidebarNavProps = { groups, locale: "en", SidebarNav, port, useSitesSnapshot,
    translateNavLabel, useSidebar: () => ({ collapsed: false }), useSitesSidebarNavHook: useSitesSidebarNav };
  const { rerender } = render(<SitesSidebarNav {...props} />);
  const sites = screen.getByRole("link", { name: "Sites" });
  expect(sites.querySelector(".jini-sites-label")).toBeNull();
  rerender(<SitesSidebarNav {...props} groups={[{ items: [{ id: "posts", label: "Posts", href: "/admin/posts" }] }]} />);
  expect(useSitesSnapshot).toHaveBeenLastCalledWith({ port }, { enabled: false });
  expect(screen.queryByRole("link", { name: "Sites" })).toBeNull();
  expect(screen.getByRole("link", { name: "Posts" }).getAttribute("href")).toBe("/admin/posts");
});
