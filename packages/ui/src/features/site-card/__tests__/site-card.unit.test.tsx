// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SiteCard, SiteCardStatus } from "../SiteCard.js";
import { SiteCardPin, SiteListToolbar, type SiteListToolbarCopy } from "../SiteListToolbar.js";

const copy: SiteListToolbarCopy = { views: "Which sites", pinnedRecent: "Recent + Pinned", all: "All sites (3)", hidden: "Hidden (1)", sortBy: "Sort by", recent: "Most recent", oldest: "Oldest", name: "A-Z" };
const controller = (overrides = {}) => ({ filter: "pinned-recent" as const, setFilter: vi.fn(), sort: "recent" as const, setSort: vi.fn(), hiddenCount: 1, ...overrides });

describe("SiteCard", () => {
  it("fills the head in reading order: name, menu, details, status, then notes", () => {
    const { container } = render(<SiteCard name="Atlas" menu={<button>menu</button>} details="SQLite" status={<SiteCardStatus label="Running" tone="running" />} notes={<p>note</p>} />);
    const head = container.querySelector(".jini-site-card__head")!;
    expect([...head.children].map((cell) => cell.textContent)).toEqual(["Atlas", "menu", "SQLite", "Running", "note"]);
  });

  it("keeps the menu level with the name when a long second line makes that cell taller", () => {
    // Centred in the row, the menu slid down the card and sat lower than on the cards beside it.
    const css = readFileSync(`${__dirname}/../site-card.css`, "utf8");
    expect(css).toMatch(/\.jini-site-card__menu \{[^}]*align-self: start;/);
  });

  it.each([
    [".jini-site-card", ["border: 1px solid var(--jini-border);", "border-radius: var(--jini-radius-md);", "background: var(--jini-bg-panel);", "color: var(--jini-text);", "box-shadow: var(--jini-shadow-sm);"]],
    [".jini-site-card__tile", ["background: var(--jini-bg-subtle);", "border-bottom: 1px solid var(--jini-border);"]],
    [".jini-site-card__placeholder", ["color: var(--jini-text-faint);"]],
    [".jini-site-card__details", ["color: var(--jini-text-faint);", "font-family: var(--jini-font-mono);"]],
    [".jini-site-card__status", ["color: var(--jini-text-faint);"]],
    [".jini-site-card__status--running", ["color: var(--jini-accent-text);"]],
    [".jini-site-card__status--running .jini-site-card__status-dot", ["box-shadow: 0 0 0 3px var(--jini-accent-ring);"]],
    [".jini-site-card__status--busy, .jini-site-card__status--warning", ["color: var(--jini-warning);"]],
    [".jini-site-card__status--danger", ["color: var(--jini-danger);"]],
    [".jini-site-list-toolbar__view", ["border: 1px solid var(--jini-border);", "color: var(--jini-text-muted);"]],
    [".jini-site-list-toolbar__view:hover", ["background: var(--jini-bg-subtle);", "color: var(--jini-text);"]],
    ['.jini-site-list-toolbar__view[aria-pressed="true"]', ["background: var(--jini-bg-subtle);", "color: var(--jini-text);", "border-color: var(--jini-border-strong);"]],
    [".jini-site-card__pin:focus-visible", ["outline: 2px solid var(--jini-accent);"]],
    [".jini-site-list-toolbar__sort", ["color: var(--jini-text-muted);"]],
    [".jini-site-list-toolbar__sort select", ["border: 1px solid var(--jini-border);", "border-radius: var(--jini-radius-sm);", "background-color: var(--jini-bg-panel);", "color: var(--jini-text);"]],
    [".jini-site-card__pin", ["border-radius: var(--jini-radius-sm);", "color: var(--jini-text-faint);"]],
    [".jini-site-card__pin:hover", ["background: var(--jini-bg-subtle);", "color: var(--jini-text);"]],
    ['.jini-site-card__pin[aria-pressed="true"]', ["color: var(--jini-accent-text);"]],
  ] as const)("themes %s through shared tokens", (selector, declarations) => {
    const css = readFileSync(`${__dirname}/../site-card.css`, "utf8");
    const rule = css.split(`${selector} {`)[1]!.split("}")[0];
    for (const declaration of declarations) expect(rule).toContain(declaration);
  });

  it("keeps the menu's cell when it has no menu, so the details stay in the first column", () => {
    const { container } = render(<SiteCard name="Atlas" details="SQLite" />);
    expect(container.querySelector(".jini-site-card__head")!.children[1]!.className).toBe("jini-site-card__menu");
  });

  it("puts the host's picture in the tile in place of the capture and placeholder", () => {
    const { container } = render(<SiteCard name="Atlas" previewSrc="/shot.png" picture={<span>my tile</span>} />);
    const tile = container.querySelector(".jini-site-card__tile")!;
    expect(tile.textContent).toBe("my tile");
    expect(tile.querySelector("img, svg")).toBeNull();
    expect(tile.hasAttribute("aria-hidden")).toBe(false);
  });

  it("shows the capture when there is one and a neutral placeholder otherwise", () => {
    const onError = vi.fn();
    const { container, rerender } = render(<SiteCard name="Atlas" previewSrc="/shot.png" onPreviewError={onError} />);
    const image = container.querySelector("img")!;
    expect(image.getAttribute("src")).toBe("/shot.png");
    fireEvent.error(image);
    expect(onError).toHaveBeenCalledOnce();
    rerender(<SiteCard name="Atlas" previewSrc={null} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".jini-site-card__placeholder")).not.toBeNull();
  });

  it("gives the whole name as a tooltip and passes extra attributes to the article", () => {
    render(<SiteCard name="A very long name" title="/sites/atlas" className="extra" />);
    expect(screen.getByRole("heading", { name: "A very long name" }).getAttribute("title")).toBe("A very long name");
    const article = screen.getByRole("article");
    expect(article.getAttribute("title")).toBe("/sites/atlas");
    expect(article.className).toBe("jini-site-card extra");
  });

  it("tints the status by tone", () => {
    const { container } = render(<SiteCardStatus label="Starting" tone="busy" title="Why" />);
    expect(container.querySelector(".jini-site-card__status--busy")!.getAttribute("title")).toBe("Why");
  });
});

describe("SiteCardPin", () => {
  it("toggles without reaching a clickable card behind it", () => {
    const onToggle = vi.fn();
    const onCard = vi.fn();
    render(<div onClick={onCard} onKeyDown={onCard}><SiteCardPin pinned label="Unpin Atlas" onToggle={onToggle} /></div>);
    const pin = screen.getByRole("button", { name: "Unpin Atlas" });
    expect(pin.getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(pin, { key: "Enter" });
    fireEvent.click(pin);
    expect(onToggle).toHaveBeenCalledOnce();
    expect(onCard).not.toHaveBeenCalled();
  });
});

describe("SiteCardPin state", () => {
  it("draws an outline pin while unpinned and a filled pin once pinned", () => {
    const { rerender } = render(<SiteCardPin pinned={false} label="Pin Atlas" onToggle={vi.fn()} />);
    const pin = screen.getByRole("button", { name: "Pin Atlas" });
    expect(pin.getAttribute("aria-pressed")).toBe("false");
    expect(pin.querySelector("svg")?.getAttribute("fill")).toBe("none");
    rerender(<SiteCardPin pinned label="Pin Atlas" onToggle={vi.fn()} />);
    expect(pin.querySelector("svg")?.getAttribute("fill")).toBe("currentColor");
  });
});

describe("SiteListToolbar", () => {
  it("offers Hidden only once something is hidden", () => {
    const { rerender } = render(<SiteListToolbar list={controller()} copy={copy} />);
    expect(screen.getByRole("button", { name: "Hidden (1)" })).toBeTruthy();
    rerender(<SiteListToolbar list={controller({ hiddenCount: 0 })} copy={copy} />);
    expect(screen.queryByRole("button", { name: "Hidden (1)" })).toBeNull();
  });

  it("marks the open view and reports a change of view and of sort", () => {
    const list = controller();
    render(<SiteListToolbar list={list} copy={copy} />);
    expect(screen.getByRole("button", { name: "Recent + Pinned" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "All sites (3)" }));
    expect(list.setFilter).toHaveBeenCalledWith("all");
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "name" } });
    expect(list.setSort).toHaveBeenCalledWith("name");
  });
});
