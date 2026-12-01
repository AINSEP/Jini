import "@testing-library/jest-dom/vitest";
import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";
import { FetchQueryProvider, useFetchQuery } from "@jini-ai/ui/fetch-query";
import { Dialog } from "@jini-ai/ui-kit/react";
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { expect, it, vi } from "vitest";
import { acceptedMediaItems, useMediaPickerItems } from "../../../media/MediaPickerDialog/MediaPickerDialog.hooks.js";
import { bindMediaContentEditor, type MediaContentEditorProps } from "../MediaContentEditor.js";
import { useMediaContentEditor } from "../MediaContentEditor.hooks.js";

function asset(slug: string, title: string, contentType: string): AdminMedia {
  return {
    id: `id-${slug}`, workspaceId: "library", slug, title, contentType, alt: `${title} alt`, caption: `${title} caption`, credit: "",
    status: "active", sha256: "0".repeat(64), createdAt: "2026-01-01", updatedAt: "2026-01-01", version: 1,
    width: null, height: null, cssClass: null, htmlAttributes: null, publicUrl: `/m/${slug}`,
  };
}

const assets = [
  asset("sweet-pea", "Sweet pea", "image/png"), asset("ink-animation", "Ink animation", "video/webm"),
  asset("wind-chime", "Wind chime", "audio/mpeg"), asset("instructions", "Instructions", "application/pdf"),
];
const acceptsMedia: MediaContentEditorProps["deps"]["acceptsMedia"] = ({ item, accept }) =>
  accept.some((pattern) => item.contentType?.startsWith(pattern.slice(0, -1)));

const kit: MediaContentEditorProps["kit"] = {
  Icon: ({ name, size, ...aria }) => <svg role="img" data-glyph={name} width={size} height={size} {...aria} />,
  InfoTip: () => null,
  DockHeaderTip: ({ children }) => <>{children}</>,
  Dialog,
  DevicePreviewFrame: ({ children }) => <div>{children}</div>,
  HtmlAttributeRows: () => null,
};

const hooks: MediaContentEditorProps["hooks"] = {
  useEffect, useMemo, useRef, useState, useEditor: useMediaContentEditor,
  useMediaPickerItems: ({ port }, { locale }) => useMediaPickerItems({
    port, locale, useFetchQueryHook: useFetchQuery, describeError: ({ fallback }) => fallback, translate: ({ key }) => key,
  }),
  useTabBarKeyboard: () => ({ onKeyDown: () => {} }),
  usePreview: ({ config }) => ({ loading: false, error: null, document: JSON.stringify(config), paneWidth: 400, frameRef: () => {} }),
};

type Config = Record<string, unknown>;
type ListMedia = MediaContentEditorProps["deps"]["port"]["listMedia"];
function renderEditor(initial: Config, listMedia: ListMedia = async () => ({ media: assets })) {
  const port = { listMedia, mediaOriginalUrl: ({ id }: { id: string }) => `/original/${id}` };
  const Editor = bindMediaContentEditor({
    hooks, kit, deps: { acceptedMediaItems, port, locale: "en", acceptsMedia, resolveTabBarTabIndex: ({ activeId, tab }) => activeId === tab.id ? 0 : -1 },
  });
  const changes = vi.fn<(config: Config) => void>();
  function Harness() {
    const [config, setConfig] = useState(initial);
    return <FetchQueryProvider><Editor widgetType="media" config={config} onChange={(next) => { changes(next); setConfig(next); }} agentHandle="widget-media" /></FetchQueryProvider>;
  }
  render(<Harness />);
  return { changes };
}

const savedConfig = () => JSON.parse(screen.getByTitle("Preview").getAttribute("srcdoc") ?? "null") as unknown;

it("starts with an empty Single layout and clamps or clears columns in Grid", () => {
  renderEditor({ mode: "media", layout: "single", items: [] }, () => new Promise(() => {}));
  expect(screen.getByText("No media yet. Choose from the library or add one by slug.")).toBeVisible();
  expect(screen.getByRole("radio", { name: "Single" })).toBeChecked();
  expect(screen.queryByRole("spinbutton", { name: "Columns" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "Grid" }));
  const columns = screen.getByRole("spinbutton", { name: "Columns" });
  expect(columns).toHaveAttribute("data-agent-element", "widget-media-columns");
  fireEvent.change(columns, { target: { value: "14" } });
  expect(columns).toHaveValue(6);
  expect(savedConfig()).toEqual({ mode: "media", layout: "grid", columns: 6, items: [] });
  fireEvent.change(columns, { target: { value: "0" } });
  expect(columns).toHaveValue(1);
  fireEvent.change(columns, { target: { value: "" } });
  expect(columns).toHaveValue(3);
  expect(savedConfig()).toEqual({ mode: "media", layout: "grid", items: [] });
});

it.each([
  { reason: "empty", slug: "", message: "Type a media slug." },
  { reason: "invalid", slug: "bad/slug", message: "Slugs can't contain spaces or slashes." },
  { reason: "duplicate", slug: " sweet-pea ", message: "Already in this list." },
  { reason: "unknown", slug: "not-in-library", message: 'No media with the slug "not-in-library".' },
])("shows the $reason slug refusal without changing saved items", async ({ slug, message }) => {
  const { changes } = renderEditor({ mode: "media", layout: "single", items: [{ slug: "sweet-pea" }] });
  await screen.findByPlaceholderText("Sweet pea alt");
  const input = screen.getByLabelText("Add by slug");
  fireEvent.change(input, { target: { value: slug } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(screen.getByRole("alert")).toHaveTextContent(message);
  expect(input).toHaveAttribute("aria-invalid", "true");
  expect(changes).not.toHaveBeenCalled();
  expect(savedConfig()).toEqual({ mode: "media", layout: "single", items: [{ slug: "sweet-pea" }] });
  fireEvent.change(input, { target: { value: "wind-chime" } });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(input).not.toHaveAttribute("aria-invalid");
});

it("adds a trimmed slug by keyboard, shows the library fallback text, and reorders the stored rows", async () => {
  renderEditor({ mode: "media", layout: "single", items: [{ slug: "sweet-pea", alt: "Authored alt" }] });
  await screen.findByPlaceholderText("Sweet pea alt");
  const input = screen.getByLabelText("Add by slug");
  fireEvent.change(input, { target: { value: " wind-chime " } });
  fireEvent.keyDown(input, { key: "Enter" });

  expect(input).toHaveValue("");
  expect(screen.getByRole("textbox", { name: "Media slug 2" })).not.toHaveAttribute("aria-invalid");
  expect(screen.getByRole("textbox", { name: "Caption 2" })).toHaveAttribute("placeholder", "Wind chime caption");
  expect(screen.getByRole("img", { name: "Audio file" })).toHaveAttribute("data-glyph", "volume");
  expect(screen.getByRole("button", { name: "Move up 1" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Move up 2" }));
  expect(savedConfig()).toEqual({ mode: "media", layout: "single", items: [{ slug: "wind-chime" }, { slug: "sweet-pea", alt: "Authored alt" }] });
});

it("preserves both drafts during editing and warns when saving Raw HTML will drop structured content", () => {
  const { changes } = renderEditor({ mode: "media", layout: "single", items: [{ slug: "sweet-pea" }] }, () => new Promise(() => {}));
  fireEvent.click(screen.getByRole("tab", { name: "Raw HTML" }));
  expect(changes).not.toHaveBeenCalled();
  const source = screen.getByRole("textbox", { name: "HTML source" });
  fireEvent.change(source, { target: { value: "<p>A new draft</p>" } });
  expect(screen.getByText("Saving keeps only this tab. The other tab's content will be dropped.")).toHaveAttribute("role", "status");
  expect(savedConfig()).toEqual({ mode: "html", html: "<p>A new draft</p>" });
  fireEvent.click(screen.getByRole("tab", { name: "Media" }));
  expect(screen.getByRole("textbox", { name: "Media slug 1" })).toHaveValue("sweet-pea");
  fireEvent.click(screen.getByRole("tab", { name: "Raw HTML" }));
  expect(screen.getByRole("textbox", { name: "HTML source" })).toHaveValue("<p>A new draft</p>");
});

it("warns and marks only Raw HTML over the size limit as invalid", () => {
  renderEditor({ mode: "html", html: "x".repeat(65_536) }, () => new Promise(() => {}));
  const source = screen.getByRole("textbox", { name: "HTML source" });
  expect(source).not.toHaveAttribute("aria-invalid");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();

  fireEvent.change(source, { target: { value: "x".repeat(65_537) } });
  expect(source).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByRole("alert")).toHaveTextContent(`HTML is longer than ${(65_536).toLocaleString()} characters and won't save.`);
});

it("renders the library loading and populated states, discards cancelled checks, and appends media in selection order", async () => {
  let displayLibrary!: (answer: { media: AdminMedia[] }) => void;
  const loading = new Promise<{ media: AdminMedia[] }>((resolve) => { displayLibrary = resolve; });
  renderEditor({ mode: "media", layout: "grid", items: [{ slug: "instructions" }] }, () => loading);
  const choose = screen.getByRole("button", { name: "Choose from library" });
  fireEvent.click(choose);
  let dialog = screen.getByRole("dialog", { name: "Choose media" });
  expect(within(dialog).getByText("Loading media…")).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Add selected" })).toBeDisabled();
  await act(async () => displayLibrary({ media: assets }));
  const check = await within(dialog).findByRole("checkbox", { name: "Ink animation" });
  expect(check.closest("label")?.querySelector("[data-glyph]")).toHaveAttribute("data-glyph", "play");
  expect(within(dialog).getByRole("checkbox", { name: "Wind chime" }).closest("label")?.querySelector("[data-glyph]")).toHaveAttribute("data-glyph", "volume");
  expect(within(dialog).getByRole("checkbox", { name: "Sweet pea" }).closest("label")?.querySelector("img")).toHaveAttribute("src", "/original/id-sweet-pea");
  expect(within(dialog).queryByRole("checkbox", { name: "Instructions" })).not.toBeInTheDocument();
  fireEvent.click(check);
  expect(check).toBeChecked();
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(savedConfig()).toEqual({ mode: "media", layout: "grid", items: [{ slug: "instructions" }] });
  expect(screen.getByRole("textbox", { name: "Media slug 1" }).closest("li")?.querySelector("[data-glyph='image']")).toBeInTheDocument();

  fireEvent.click(choose);
  dialog = screen.getByRole("dialog", { name: "Choose media" });
  const video = within(dialog).getByRole("checkbox", { name: "Ink animation" });
  const image = within(dialog).getByRole("checkbox", { name: "Sweet pea" });
  expect(video).not.toBeChecked();
  expect(image).not.toBeChecked();
  fireEvent.click(video);
  fireEvent.click(image);
  const confirm = within(dialog).getByRole("button", { name: "Add selected" });
  expect(confirm).toHaveAttribute("data-agent-element", "widget-media-picker-add");
  fireEvent.click(confirm);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("img", { name: "Video file" })).toHaveAttribute("data-glyph", "play");
  expect(savedConfig()).toEqual({ mode: "media", layout: "grid", items: [{ slug: "instructions" }, { slug: "ink-animation" }, { slug: "sweet-pea" }] });
});

it("inserts selected audio and image snippets at the Raw HTML selection and restores focus and caret", async () => {
  renderEditor({ mode: "html", html: "headREPLACEtail" });
  const source = screen.getByRole("textbox", { name: "HTML source" });
  if (!(source instanceof HTMLTextAreaElement)) throw new Error("expected HTML textarea");
  source.focus();
  source.setSelectionRange(4, 11);
  const openPicker = screen.getByRole("button", { name: "Insert media…" });
  openPicker.focus();
  fireEvent.click(openPicker);
  const dialog = screen.getByRole("dialog", { name: "Choose media" });
  fireEvent.click(await within(dialog).findByRole("checkbox", { name: "Wind chime" }));
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Sweet pea" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add selected" }));
  const inserted = '<audio data-media-slug="wind-chime" controls></audio>\n<img data-media-slug="sweet-pea" alt="Sweet pea alt">';

  expect(savedConfig()).toEqual({ mode: "html", html: `head${inserted}tail` });
  expect(source).toHaveValue(`head${inserted}tail`);
  expect(source).toHaveFocus();
  expect([source.selectionStart, source.selectionEnd]).toEqual([4 + inserted.length, 4 + inserted.length]);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

it("appends at the end when no textarea is attached and skips a selected asset that left the library", () => {
  const stillAvailable = asset("kept", "Kept", "image/png");
  const removed = asset("removed", "Removed", "video/mp4");
  const port = { listMedia: async () => ({ media: [] }), mediaOriginalUrl: () => "/unused" };
  const { result, rerender } = renderHook(({ items }) => {
    const [config, onChange] = useState<Config>({ mode: "html", html: "<hr>" });
    return useMediaContentEditor({ config, onChange, widgetType: "media", port, locale: "en", useEffect, useMemo, useRef, useState, acceptedMediaItems, acceptsMedia,
      useMediaPickerItems: () => ({ items, error: null }),
    });
  }, { initialProps: { items: [stillAvailable, removed] } });

  act(() => result.current.openPicker({ target: "html" }));
  act(() => result.current.togglePicked({ slug: "removed" }));
  act(() => result.current.togglePicked({ slug: "kept" }));
  rerender({ items: [stillAvailable] });
  act(() => result.current.confirmPicker());

  expect(result.current.html).toBe('<hr><img data-media-slug="kept" alt="Kept alt">');
  expect(result.current.picker).toBeNull();
});

it("disables both adding methods at the 50-item limit without changing the stored rows", () => {
  const items = Array.from({ length: 50 }, (_, index) => ({ slug: `asset-${index}` }));
  const { changes } = renderEditor({ mode: "media", layout: "grid", items }, () => new Promise(() => {}));

  expect(screen.getByRole("button", { name: "Choose from library" })).toBeDisabled();
  expect(screen.getByLabelText("Add by slug")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
  expect(screen.getByText("50 / 50")).toBeVisible();
  expect(changes).not.toHaveBeenCalled();
});

it("does not emit a configuration write for a move already at an editor boundary", () => {
  const onChange = vi.fn();
  const config = { mode: "media", items: [{ slug: "edge" }] };
  const { result } = renderHook(() => useMediaContentEditor({
    config, onChange, widgetType: "media", locale: "en", acceptedMediaItems, acceptsMedia,
    useEffect, useMemo, useRef, useState, useMediaPickerItems: () => ({ items: null, error: null }),
    port: { listMedia: async () => ({ media: [] }), mediaOriginalUrl: () => "/unused" },
  }));

  act(() => result.current.moveItem({ index: 0, delta: -1 }));
  expect(result.current.rows.map(({ item }) => item.slug)).toEqual(["edge"]);
  expect(onChange).not.toHaveBeenCalled();
});


it("edits layout metadata, authored text and slug, then removes only the addressed row", async () => {
  renderEditor({ mode: "media", layout: "grid", items: [{ slug: "sweet-pea", alt: "Authored", caption: "Caption" }, { slug: "wind-chime" }] });
  await screen.findByPlaceholderText("Sweet pea alt");
  fireEvent.change(screen.getByLabelText("Aspect ratio"), { target: { value: "16/9" } });
  fireEvent.change(screen.getByLabelText("CSS class"), { target: { value: " wide " } });
  fireEvent.change(screen.getByLabelText("Caption 1"), { target: { value: "New caption" } });
  fireEvent.change(screen.getByLabelText("Alt text 1"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Media slug 1"), { target: { value: " ink-animation " } });
  expect(savedConfig()).toEqual({ mode: "media", layout: "grid", aspectRatio: "16/9", cssClass: "wide",
    items: [{ slug: "ink-animation", caption: "New caption" }, { slug: "wind-chime" }] });
  fireEvent.click(screen.getByRole("button", { name: "Move up 2" }));
  expect(savedConfig()).toEqual({ mode: "media", layout: "grid", aspectRatio: "16/9", cssClass: "wide",
    items: [{ slug: "wind-chime" }, { slug: "ink-animation", caption: "New caption" }] });
  fireEvent.click(screen.getByRole("button", { name: "Remove 2" }));
  expect(savedConfig()).toEqual({ mode: "media", layout: "grid", aspectRatio: "16/9", cssClass: "wide", items: [{ slug: "wind-chime" }] });
});

it("keeps the line gutter aligned with the edited HTML source", () => {
  renderEditor({ mode: "html", html: "first\nsecond\nthird" }, () => new Promise(() => {}));
  const source = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "HTML source" });
  const gutter = source.parentElement!.querySelector<HTMLDivElement>(".media-content-editor__gutter")!;
  expect(gutter.textContent).toBe("1\n2\n3");
  source.scrollTop = 37;
  fireEvent.scroll(source);
  expect(gutter.scrollTop).toBe(37);
  fireEvent.change(source, { target: { value: "<p>New source</p>" } });
  expect(savedConfig()).toEqual({ mode: "html", html: "<p>New source</p>" });
  expect(gutter.textContent).toBe("1");
});

it("diagnoses invalid and duplicate rows while preserving unrelated overrides", () => {
  const config = { mode: "media", layout: "single", items: [
    { slug: "bad/slug" }, { slug: "same", alt: "Keep", caption: "Keep caption" }, { slug: "same" },
  ] };
  const onChange = vi.fn();
  const { result } = renderHook(() => useMediaContentEditor({
    config, onChange, widgetType: "media", locale: "en", acceptedMediaItems, acceptsMedia,
    useEffect, useMemo, useRef, useState, useMediaPickerItems: () => ({ items: [], error: null }),
    port: { listMedia: async () => ({ media: [] }), mediaOriginalUrl: () => "/unused" },
  }));
  expect(result.current.rows.map(({ item, problem }) => [item.slug, problem])).toEqual([
    ["bad/slug", "invalid"], ["same", "unknown"], ["same", "duplicate"],
  ]);
  act(() => result.current.updateItem({ index: 1, patch: { caption: undefined } }));
  expect(onChange).toHaveBeenLastCalledWith({ mode: "media", layout: "single", items: [
    { slug: "bad/slug" }, { slug: "same", alt: "Keep" }, { slug: "same" },
  ] });
  act(() => result.current.setHtmlAttributes({ htmlAttributes: 'data-theme="dark"' }));
  expect(onChange).toHaveBeenLastCalledWith({ ...config, htmlAttributes: 'data-theme="dark"' });
});


it.each([
  { loading: true, error: null, message: "Loading preview…" },
  { loading: false, error: "render failed", message: "Preview unavailable." },
])("reports preview status $message while keeping authored content editable", ({ loading, error, message }) => {
  const Editor = bindMediaContentEditor({ kit, deps: { acceptedMediaItems, acceptsMedia, locale: "en",
    port: { listMedia: async () => ({ media: [] }), mediaOriginalUrl: () => "/unused" },
    resolveTabBarTabIndex: ({ activeId, tab }) => activeId === tab.id ? 0 : -1 },
    hooks: { ...hooks, useMediaPickerItems: () => ({ items: [], error: null }),
      usePreview: () => ({ loading, error, document: "<p>Last preview</p>", paneWidth: 400, frameRef: () => {} }) } });
  render(<Editor widgetType="media" config={{ mode: "html", html: "<p>Draft</p>" }} onChange={vi.fn()} />);
  expect(screen.getByRole("status")).toHaveTextContent(message);
  expect(screen.getByRole("textbox", { name: "HTML source" })).toHaveValue("<p>Draft</p>");
  expect(screen.getByTitle("Preview").getAttribute("srcdoc")).toBe("<p>Last preview</p>");
});

it("attribute-row edits reach the saved configuration through the bound controller", () => {
  const Editor = bindMediaContentEditor({ kit: { ...kit, HtmlAttributeRows: ({ value, onChange }) =>
    <label>Attribute source<input value={value} onChange={event => onChange(event.target.value)} /></label> },
    deps: { acceptedMediaItems, acceptsMedia, locale: "en", port: { listMedia: async () => ({ media: [] }), mediaOriginalUrl: () => "/unused" },
      resolveTabBarTabIndex: ({ activeId, tab }) => activeId === tab.id ? 0 : -1 },
    hooks: { ...hooks, useMediaPickerItems: () => ({ items: [], error: null }) } });
  function Harness() {
    const [config, onChange] = useState<Config>({ mode: "media", layout: "single", items: [], htmlAttributes: 'data-old="yes"' });
    return <Editor widgetType="media" config={config} onChange={onChange} />;
  }
  render(<Harness />);
  fireEvent.change(screen.getByLabelText("Attribute source"), { target: { value: 'data-new="yes"' } });
  expect(savedConfig()).toEqual({ mode: "media", layout: "single", items: [], htmlAttributes: 'data-new="yes"' });
});


it("an explicit library port supplies the row fallback instead of the bound default", async () => {
  const override = { listMedia: vi.fn<ListMedia>(async () => ({ media: assets })), mediaOriginalUrl: ({ id }: { id: string }) => `/override/${id}` };
  const Editor = bindMediaContentEditor({ kit, hooks, deps: { acceptedMediaItems, acceptsMedia, locale: "en",
    port: { listMedia: async () => { throw new Error("default port must not be used"); }, mediaOriginalUrl: () => "/wrong" },
    resolveTabBarTabIndex: ({ activeId, tab }) => activeId === tab.id ? 0 : -1 } });
  render(<FetchQueryProvider><Editor widgetType="media" port={override}
    config={{ mode: "media", items: [{ slug: "sweet-pea" }] }} onChange={vi.fn()} /></FetchQueryProvider>);
  expect(await screen.findByPlaceholderText("Sweet pea alt")).toHaveValue("");
  expect(override.listMedia).toHaveBeenCalledTimes(1);
  const image = screen.getByRole("list").querySelector("img");
  expect(image).toHaveAttribute("src", "/override/id-sweet-pea");
});

it("reselecting the active tab does not emit a replacement config", () => {
  const { changes } = renderEditor({ mode: "media", layout: "single", items: [{ slug: "sweet-pea" }] }, () => new Promise(() => {}));
  fireEvent.click(screen.getByRole("tab", { name: "Media" }));
  expect(screen.getByRole("tab", { name: "Media" })).toHaveAttribute("aria-selected", "true");
  expect(savedConfig()).toEqual({ mode: "media", layout: "single", items: [{ slug: "sweet-pea" }] });
  expect(changes).not.toHaveBeenCalled();
});

it('shows a library failure while preserving the authored media and its editing controls', async () => {
  const initial = { mode: 'media', layout: 'single', items: [{ slug: 'sweet-pea', alt: 'Author text' }] };
  const { changes } = renderEditor(initial, async () => { throw new Error('library offline'); });
  expect(await screen.findByRole('alert')).toHaveTextContent('failed to load media');
  expect(screen.getByRole('textbox', { name: 'Media slug 1' })).toHaveValue('sweet-pea');
  expect(screen.getByRole('textbox', { name: 'Alt text 1' })).toHaveValue('Author text');
  expect(screen.getByRole('button', { name: 'Choose from library' })).toBeEnabled();
  expect(savedConfig()).toEqual(initial);
  expect(changes).not.toHaveBeenCalled();
});

it('associates invalid and duplicate diagnostics with their slug rows, including a numeric-leading slug', () => {
  renderEditor({ mode: 'media', layout: 'single', items: [{ slug: '9-cover' }, { slug: 'bad/slug' }, { slug: '9-cover' }] }, () => new Promise(() => {}));
  const first = screen.getByRole('textbox', { name: 'Media slug 1' });
  expect(first).not.toHaveClass('is-end-first');
  expect(first).not.toHaveAttribute('aria-invalid');
  const invalid = screen.getByRole('textbox', { name: 'Media slug 2' });
  expect(invalid).toHaveAttribute('aria-invalid', 'true');
  expect(within(invalid.closest('li')!).getByText("Slugs can't contain spaces or slashes.")).toBeVisible();
  const duplicate = screen.getByRole('textbox', { name: 'Media slug 3' });
  expect(duplicate).toHaveAttribute('aria-invalid', 'true');
  expect(within(duplicate.closest('li')!).getByText('Already in this list.')).toBeVisible();
});

it('moving a row down saves the new order and keeps each row\'s authored text with its slug', () => {
  renderEditor({ mode: 'media', layout: 'single', items: [
    { slug: 'sweet-pea', alt: 'Flower text' }, { slug: 'wind-chime', caption: 'Chime text' }, { slug: 'ink-animation' },
  ] }, () => new Promise(() => {}));
  act(() => screen.getByRole('button', { name: 'Move down 1' }).click());
  expect(savedConfig()).toEqual({ mode: 'media', layout: 'single', items: [
    { slug: 'wind-chime', caption: 'Chime text' }, { slug: 'sweet-pea', alt: 'Flower text' }, { slug: 'ink-animation' },
  ] });
  expect(screen.getByRole('textbox', { name: 'Media slug 1' })).toHaveValue('wind-chime');
  expect(screen.getByRole('textbox', { name: 'Caption 1' })).toHaveValue('Chime text');
  expect(screen.getByRole('textbox', { name: 'Alt text 2' })).toHaveValue('Flower text');
  expect(screen.getByRole('button', { name: 'Move down 3' })).toBeDisabled();
});

it('renders the controller\'s item-limit refusal without saving a fifty-first item', () => {
  let controller!: ReturnType<typeof useMediaContentEditor>;
  const changes = vi.fn();
  const items = Array.from({ length: 50 }, (_, index) => ({ slug: `asset-${index}` }));
  const config = { mode: 'media', layout: 'grid', items };
  const Editor = bindMediaContentEditor({ kit, hooks: { ...hooks,
    useMediaPickerItems: () => ({ items: null, error: null }),
    useEditor: input => { controller = useMediaContentEditor(input); return controller; },
  }, deps: { acceptedMediaItems, acceptsMedia, locale: 'en',
    port: { listMedia: async () => ({ media: [] }), mediaOriginalUrl: () => '/unused' },
    resolveTabBarTabIndex: ({ activeId, tab }) => activeId === tab.id ? 0 : -1,
  } });
  render(<Editor widgetType="media" config={config} onChange={changes} />);
  // The public controller also guards callers that add programmatically, bypassing disabled UI.
  act(() => controller.setSlugDraft({ value: 'extra' }));
  act(() => controller.addSlug());
  expect(screen.getByRole('alert')).toHaveTextContent('Up to 50 items.');
  expect(screen.getByLabelText('Add by slug')).toHaveValue('extra');
  expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
  expect(savedConfig()).toEqual(config);
  expect(changes).not.toHaveBeenCalled();
});


it("the host tab keyboard callback switches the visible tab without saving empty HTML", () => {
  const changes = vi.fn();
  const Editor = bindMediaContentEditor({ kit, deps: { acceptedMediaItems, acceptsMedia, locale: "en",
    port: { listMedia: async () => ({ media: [] }), mediaOriginalUrl: () => "/unused" },
    resolveTabBarTabIndex: ({ activeId, tab }) => activeId === tab.id ? 0 : -1 },
    hooks: { ...hooks, useMediaPickerItems: () => ({ items: [], error: null }),
      useTabBarKeyboard: ({ onChange }) => ({ onKeyDown: event => { if (event.key === "ArrowRight") onChange("html"); } }) } });
  render(<Editor widgetType="media" config={{ mode: "media", layout: "single", items: [{ slug: "owl" }] }} onChange={changes} />);
  fireEvent.keyDown(screen.getByRole("tablist", { name: "Widget content" }), { key: "ArrowRight" });
  expect(screen.getByRole("tab", { name: "Raw HTML" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("textbox", { name: "HTML source" })).toHaveValue("");
  expect(changes).not.toHaveBeenCalled();
});
