// @vitest-environment jsdom
import userEvent from "@testing-library/user-event";
import { fireEvent, render, screen } from '../../__tests__/fetch-query-support.js';
import { describe, expect, it, vi } from 'vitest';
import { PostSettingsDialog, type PostSettingsDialogProps } from '../PostSettingsDialog.js';

/** `t` is injected; prefixing proves every visible label goes through it. */
const t = (text: string) => `~${text}`;

function renderDialog(overrides: Partial<PostSettingsDialogProps> = {}) {
  const onKeyDown = vi.fn();
  const props: PostSettingsDialogProps = {
    hooks: { useTabBarKeyboard: vi.fn(() => ({ onKeyDown })) },
    resolveTabBarTabIndex: ({ activeId, tab }) => (tab.id === activeId ? 0 : -1),
    dialog: { open: true, tab: 'author', setTab: vi.fn(), openDialog: vi.fn(), closeDialog: vi.fn() },
    kindLabel: 'post', author: 'Ada', setAuthor: vi.fn(), showAuthor: true, setShowAuthor: vi.fn(),
    publishAtInput: '', setPublishAtInput: vi.fn(), scheduled: false, t,
    ...overrides,
  };
  return { props, onKeyDown, ...render(<PostSettingsDialog {...props} />) };
}

describe('PostSettingsDialog', () => {
  it('calls the injected tab keyboard hook even while closed, and renders nothing then', () => {
    const { props, container } = renderDialog({ dialog: { open: false, tab: 'author', setTab: vi.fn(), openDialog: vi.fn(), closeDialog: vi.fn() } });
    expect(props.hooks.useTabBarKeyboard).toHaveBeenCalledWith(expect.objectContaining({ activeId: 'author' }));
    expect(container.innerHTML).toBe('');
  });

  it('renders the kind-aware title, jini classes and the author tab panel', () => {
    renderDialog({ kindLabel: 'page' });
    expect(screen.getByRole('tablist').getAttribute('aria-label')).toBe('~Page settings');
    expect(document.querySelector('.jini-post-settings-dialog')).not.toBeNull();
    expect(document.querySelector('.jini-post-settings-tabs')).not.toBeNull();
    expect(document.querySelector('.jini-post-settings-panel input')).not.toBeNull();
    expect(document.querySelector('.jini-post-dialog.jini-post-settings-dialog')).not.toBeNull();
    expect(document.querySelector('.jini-post-settings-dialog__footer > .jini-post-settings-dialog__actions button')?.textContent).toBe('~Done');
    expect(screen.getAllByRole('tab').map((tab) => [tab.textContent, tab.getAttribute('aria-selected')])).toEqual([
      ['~Author', 'true'], ['~Publish', 'false'],
    ]);
  });

  it('routes tab clicks, keyboard and Done to the controller and hook', () => {
    const { props, onKeyDown } = renderDialog();
    fireEvent.click(screen.getByRole('tab', { name: '~Publish' }));
    expect(props.dialog.setTab).toHaveBeenCalledWith('publish');
    fireEvent.keyDown(screen.getByRole('tablist'), { key: 'ArrowRight' });
    expect(onKeyDown).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '~Done' }));
    expect(props.dialog.closeDialog).toHaveBeenCalled();
  });

  it('emits only jini-* classes (the host twins its own chrome onto them)', () => {
    renderDialog();
    const classes = [...document.querySelectorAll('[class]')].flatMap((element) => [...element.classList]);
    expect(classes.length).toBeGreaterThan(0);
    expect(classes.filter((name) => !name.startsWith('jini-'))).toEqual([]);
  });
});

it("forwards the keyboard hook's selected tab and renders its publishing controls", async () => {
  const user = userEvent.setup();
  const setTab = vi.fn();
  const dialog: PostSettingsDialogProps["dialog"] = {
    open: true, tab: "author", setTab, openDialog: vi.fn(), closeDialog: vi.fn(),
  };
  const { props, rerender } = renderDialog({
    dialog, scheduled: true, publishAtInput: "2026-05-19T17:30",
    hooks: { useTabBarKeyboard: ({ onChange }) => ({
      onKeyDown: (event) => { if (event.key === "ArrowRight") onChange("publish"); },
    }) },
  });
  await user.tab();
  // Start with the author tab focused before driving the tablist's keyboard event.
  screen.getByRole("tab", { name: "~Author" }).focus();
  await user.keyboard("{ArrowRight}");
  expect(setTab.mock.calls).toEqual([["publish"]]);
  rerender(<PostSettingsDialog {...props} dialog={{ ...dialog, tab: "publish" }} />);
  expect(screen.getByLabelText(/^~Publish at/)).toHaveValue("2026-05-19T17:30");
  expect(screen.getByText("~Scheduled")).toBeVisible();
});

it("shows the featured checkbox in post publishing settings when the host binds it", async () => {
  const user = userEvent.setup();
  const setFeatured = vi.fn();
  const dialog: PostSettingsDialogProps["dialog"] = {
    open: true, tab: "publish", setTab: vi.fn(), openDialog: vi.fn(), closeDialog: vi.fn(),
  };
  const { props, rerender } = renderDialog({ dialog, setFeatured });
  const box = screen.getByRole("checkbox", { name: "~Feature this post" });
  expect(box).not.toBeChecked();
  await user.click(box);
  expect(setFeatured).toHaveBeenLastCalledWith(true);
  rerender(<PostSettingsDialog {...props} featured />);
  expect(box).toBeChecked();
  await user.click(box);
  expect(setFeatured).toHaveBeenLastCalledWith(false);
  rerender(<PostSettingsDialog {...props} kindLabel="page" />);
  expect(screen.queryByRole("checkbox", { name: "~Feature this post" })).toBeNull();
});

it("links the visible panel to its selected tab", () => {
  renderDialog();
  const active = screen.getByRole("tab", { selected: true });
  const panel = screen.getByRole("tabpanel");
  expect(active.id).not.toBe("");
  expect(panel.id).not.toBe("");
  expect(panel.getAttribute("aria-labelledby")).toBe(active.id);
  for (const tab of screen.getAllByRole("tab")) expect(tab.getAttribute("aria-controls")).toBe(panel.id);
});
