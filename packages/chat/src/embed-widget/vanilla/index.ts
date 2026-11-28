const ARIA_LABEL = 'aria-label';

import { CHAT_BUBBLE_STYLE } from '../../contracts/chat-bubble-style.js';
import { createVanillaChatController } from './state.js';
import type { VanillaChatControllerArgs, VanillaChatState } from './state.js';
export { createVanillaChatController } from './state.js';
export type { VanillaChatControllerArgs, VanillaChatState } from './state.js';

export interface VanillaChatCopy {
  readonly title: string;
  readonly fabLabel: string;
  readonly placeholder: string;
  readonly send: string;
  readonly stop: string;
  readonly close: string;
  readonly reset: string;
  readonly resetQuestion: string;
  readonly confirm: string;
  readonly confirmDraft?: string;
  readonly keep: string;
  readonly thinking: string;
  readonly greeting?: string;
  readonly suggestionsLabel?: string;
}
export interface MountVanillaChatArgs extends Omit<VanillaChatControllerArgs, 'onChange'> {
  readonly element: HTMLElement;
  readonly document: Document;
  readonly copy: VanillaChatCopy;
  readonly suggestions?: readonly string[];
  /** Host renderer must escape raw HTML and reject unsafe link protocols. */
  readonly renderMarkdown: (args: { content: string; element: HTMLElement }) => void;
  readonly scheduleFrame: (args: { callback: () => void }) => () => void;
}

function svgIcon({ document, path }: { document: Document; path: string }): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS(svg.namespaceURI, 'path');
  shape.setAttribute('d', path);
  shape.setAttribute('fill', 'none');
  shape.setAttribute('stroke', 'currentColor');
  shape.setAttribute('stroke-width', '2');
  svg.append(shape);
  return svg;
}

function createChatElementFactory({ document }: { document: Document }) {
  const node = <T extends keyof HTMLElementTagNameMap>(tag: T, className: string, text = '') => {
    const result = document.createElement(tag);
    result.className = className;
    result.textContent = text;
    return result;
  };
  const button = (label: string) => {
    const result = node('button', 'jini-chat-vanilla__button', label);
    result.type = 'button';
    return result;
  };
  return { node, button };
}

type ElementFactory = ReturnType<typeof createChatElementFactory>;

function createChatDialog({ args, document, copy, dom }: {
  args: MountVanillaChatArgs; document: Document; copy: VanillaChatCopy; dom: ElementFactory;
}) {
  const { node, button } = dom;
  const shell = node('div', 'jini-chat-vanilla');
  const fab = button('');
  fab.className = 'jini-chat-bubble';
  fab.setAttribute(ARIA_LABEL, copy.fabLabel);
  fab.setAttribute('aria-haspopup', 'dialog');
  fab.append(svgIcon({ document, path: 'M4 4h16v12H9l-5 4V4z' }));
  const panel = node('section', 'jini-chat-vanilla__panel');
  panel.id = `jini-chat-${args.ids({})}`;
  fab.setAttribute('aria-controls', panel.id);
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'false');
  panel.setAttribute(ARIA_LABEL, copy.title);
  const header = node('header', 'jini-chat-vanilla__header');
  const title = node('strong', 'jini-chat-vanilla__title', copy.title);
  const reset = button(copy.reset);
  const close = button('');
  close.setAttribute(ARIA_LABEL, copy.close);
  close.append(svgIcon({ document, path: 'M6 6l12 12M18 6L6 18' }));
  header.append(title, reset, close);
  const confirmation = node('div', 'jini-chat-vanilla__confirmation');
  const confirm = button(copy.confirm);
  confirm.classList.add('jini-chat-vanilla__discard');
  const keep = button(copy.keep);
  confirmation.append(node('span', '', copy.resetQuestion), confirm, keep);
  confirmation.hidden = true;
  return { shell, fab, panel, header, reset, close, confirmation, confirm, keep };
}

function createChatRegions({ dom, copy }: { dom: ElementFactory; copy: VanillaChatCopy }) {
  const { node, button } = dom;
  const log = node('div', 'jini-chat-vanilla__messages');
  log.setAttribute('role', 'log');
  log.setAttribute('aria-live', 'off');
  log.setAttribute('aria-relevant', 'additions text');
  log.setAttribute(ARIA_LABEL, copy.title);
  log.tabIndex = 0;
  const status = node('div', 'jini-chat-vanilla__status');
  status.setAttribute('role', 'status');
  const announcements = node('div', 'jini-chat-vanilla__announcements');
  announcements.setAttribute('role', 'log');
  announcements.setAttribute('aria-live', 'polite');
  announcements.setAttribute('aria-relevant', 'additions');
  announcements.setAttribute('aria-atomic', 'false');
  const error = node('div', 'jini-chat-vanilla__error');
  error.setAttribute('role', 'alert');
  const proposal = node('div', 'jini-chat-vanilla__tool-confirmation');
  proposal.hidden = true;
  proposal.setAttribute('data-agent-private', '');
  const proposalText = node('span', '');
  const go = button('Allow');
  proposal.append(proposalText, go);
  return { log, status, announcements, error, proposal };
}

function createChatComposer({ dom, document, copy }: { dom: ElementFactory; document: Document; copy: VanillaChatCopy }) {
  const { node, button } = dom;
  const form = node('form', 'jini-chat-vanilla__composer');
  const input = node('textarea', 'jini-chat-vanilla__input');
  input.placeholder = copy.placeholder;
  input.setAttribute(ARIA_LABEL, copy.placeholder);
  input.maxLength = 8000;
  input.rows = 2;
  const send = button(copy.send);
  send.type = 'submit';
  send.classList.add('jini-chat-vanilla__send');
  send.setAttribute(ARIA_LABEL, copy.send);
  send.replaceChildren(svgIcon({ document, path: 'M5 4l15 8-15 8v-6l9-2-9-2V4z' }));
  const stop = button(copy.stop);
  form.append(input, send, stop);
  return { form, input, send, stop };
}

function mountChatElements({ args, document, element, copy, dom }: {
  args: MountVanillaChatArgs; document: Document; element: HTMLElement; copy: VanillaChatCopy; dom: ElementFactory;
}) {
  const { node, button } = dom;
  const dialog = createChatDialog({ args, document, copy, dom });
  const regions = createChatRegions({ dom, copy });
  const composer = createChatComposer({ dom, document, copy });
  const { shell, fab, panel, header, confirmation } = dialog;
  const { log, status, announcements, error, proposal } = regions;
  const { form } = composer;
  const greeting = node('p', 'jini-chat-vanilla__greeting', copy.greeting);
  const suggestions = node('div', 'jini-chat-vanilla__suggestions');
  if (copy.suggestionsLabel) suggestions.setAttribute(ARIA_LABEL, copy.suggestionsLabel);
  const suggestionEntries = (args.suggestions ?? []).map(text => ({ text, button: button(text) }));
  const suggestionButtons = suggestionEntries.map(entry => entry.button);
  suggestions.append(...suggestionButtons);
  log.append(greeting, suggestions);
  panel.append(header, confirmation, log, status, announcements, error, proposal, form);
  const bubbleStyle = node('style', '', CHAT_BUBBLE_STYLE);
  shell.append(bubbleStyle, fab, panel);
  element.replaceChildren(shell);
  return { ...dialog, ...regions, ...composer, greeting, suggestions, suggestionEntries, suggestionButtons };
}

type ChatElements = ReturnType<typeof mountChatElements>;
type ChatController = ReturnType<typeof createVanillaChatController>;
type Listen = (target: EventTarget, type: string, handler: EventListener) => void;

function renderChatChrome({ view, copy, state }: { view: ChatElements; copy: VanillaChatCopy; state: VanillaChatState }): void {
  const { panel, fab, greeting, suggestions, suggestionButtons, error, status, send, input, stop } = view;
  panel.hidden = !state.open;
  panel.setAttribute('aria-modal', String(state.open));
  fab.setAttribute('aria-expanded', String(state.open));
  fab.querySelector('path')?.setAttribute('d', state.open ? 'M6 6l12 12M18 6L6 18' : 'M4 4h16v12H9l-5 4V4z');
  greeting.hidden = !copy.greeting || state.messages.length > 0;
  suggestions.hidden = suggestionButtons.length === 0 || state.messages.length > 0;
  suggestionButtons.forEach(button => { button.disabled = state.busy; });
  error.textContent = state.error ?? '';
  error.hidden = !state.error;
  status.textContent = state.busy ? copy.thinking : '';
  send.disabled = state.busy || !input.value.trim();
  input.disabled = state.busy;
  stop.hidden = !state.busy;
}

function createChatTranscript({ view, dom, args }: { view: ChatElements; dom: ElementFactory; args: MountVanillaChatArgs }) {
  const { log, announcements } = view;
  const { node } = dom;
  const rows = new Map<string, { element: HTMLElement; content: string }>();
  const liveReplies = new Set<string>();
  const createRow = ({ message }: { message: VanillaChatState['messages'][number] }) => {
    const row = { element: node('div', `jini-chat-vanilla__message jini-chat-vanilla__message--${message.role}`), content: '\0' };
    rows.set(message.id, row);
    log.append(row.element);
    return row;
  };
  const renderRow = ({ message }: { message: VanillaChatState['messages'][number] }) => {
    const row = rows.get(message.id) ?? createRow({ message });
    if (row.content === message.content) return;
    if (message.role === 'user') row.element.textContent = message.content;
    else args.renderMarkdown({ content: message.content, element: row.element });
    row.content = message.content;
  };
  const announce = ({ text }: { text: string | undefined }) => {
    if (!text) return;
    announcements.append(node('span', '', text));
    // Bound the additions-only live region without replaying earlier replies.
    while (announcements.childElementCount > 2) announcements.firstElementChild!.remove();
  };
  const announceSettledReplies = ({ messages }: { messages: VanillaChatState['messages'] }) => {
    // A dedicated additions-only region announces each LIVE settled reply once. Markdown rows
    // may be rebuilt while streaming, but restored transcripts and old text stay silent.
    for (const message of messages) {
      if (message.role !== 'assistant' || message.runStatus === 'running' || !liveReplies.delete(message.id)) continue;
      announce({ text: rows.get(message.id)?.element.textContent });
    }
  };
  const renderRows = ({ state }: { state: VanillaChatState }) => {
    const pinned = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    const ids = new Set(state.messages.map(message => message.id));
    for (const [id, row] of rows) if (!ids.has(id)) { row.element.remove(); rows.delete(id); }
    for (const message of state.messages) renderRow({ message });
    announceSettledReplies({ messages: state.messages });
    if (state.messages.length === 0) announcements.replaceChildren();
    if (pinned) log.scrollTop = log.scrollHeight;
  };
  function trackLiveReplies({ messages }: { messages: VanillaChatState['messages'] }): void {
    for (const message of messages) if (message.role === 'assistant' && message.runStatus === 'running') liveReplies.add(message.id);
  }
  return { renderRows, trackLiveReplies };
}

function createChatFocus({ view }: { view: ChatElements }) {
  const { close, input, stop, confirmation, fab } = view;
  let wasOpen = false;
  const focusEntry = ({ busy }: { busy: boolean }) => { if (busy) close.focus(); else input.focus(); };
  const moveFocus = ({ state, composerHadFocus, stopHadFocus, initialized }: {
    state: VanillaChatState; composerHadFocus: boolean; stopHadFocus: boolean; initialized: boolean;
  }) => {
    if (!state.open) return;
    if (!wasOpen && initialized) { focusEntry({ busy: state.busy }); return; }
    if (state.busy && composerHadFocus) { stop.focus(); return; }
    if (!state.busy && stopHadFocus) input.focus();
  };
  const renderFocus = ({ state, composerHadFocus, stopHadFocus, panelHadFocus, initialized }: {
    state: VanillaChatState; composerHadFocus: boolean; stopHadFocus: boolean; initialized: boolean; panelHadFocus: boolean;
  }) => {
    moveFocus({ state, composerHadFocus, stopHadFocus, initialized });
    // renderChatChrome (which always runs first) already ended modal semantics for a closed panel.
    if (!state.open && wasOpen) {
      confirmation.hidden = true;
      if (panelHadFocus) fab.focus();
    }
    wasOpen = state.open;
  };
  return { renderFocus, focusEntry };
}

function createChatRenderer({ view, document, copy, focus, transcript, args }: {
  view: ChatElements; document: Document; copy: VanillaChatCopy;
  focus: ReturnType<typeof createChatFocus>; transcript: ReturnType<typeof createChatTranscript>; args: MountVanillaChatArgs;
}) {
  const { panel, input, stop } = view;
  let initialized = false;
  let latestState: VanillaChatState;
  let framePending = false;
  let cancelRenderFrame = () => {};
  const render = ({ state }: { state: VanillaChatState }) => {
    latestState = state;
    const panelHadFocus = panel.contains(document.activeElement);
    const composerHadFocus = document.activeElement === input;
    const stopHadFocus = document.activeElement === stop;
    renderChatChrome({ view, copy, state });
    focus.renderFocus({ state, composerHadFocus, stopHadFocus, panelHadFocus, initialized });
    if (initialized && state.busy) {
      transcript.trackLiveReplies({ messages: state.messages });
      if (framePending) return;
      framePending = true;
      cancelRenderFrame = args.scheduleFrame({ callback: () => {
        framePending = false;
        transcript.renderRows({ state: latestState });
      } });
      return;
    }
    cancelRenderFrame();
    framePending = false;
    transcript.renderRows({ state });
  };
  return {
    render,
    initialize: () => { initialized = true; },
    cancelFrame: () => cancelRenderFrame(),
  };
}

function listenForComposerInput({ document, view, controller, listen }: {
  document: Document; view: ChatElements; controller: ChatController; listen: Listen;
}): void {
  const { input, panel, form } = view;
  listen(form, 'submit', event => {
    event.preventDefault();
    const text = input.value;
    if (!text.trim() || controller.getState({}).busy) return;
    input.value = '';
    void controller.send({ text }).then(() => {
      const state = controller.getState({});
      if (state.open && !state.busy && panel.contains(document.activeElement)) input.focus();
    });
  });
  listen(input, 'keydown', event => {
    const key = event as KeyboardEvent;
    if (key.key === 'Enter' && !key.shiftKey && !key.isComposing) { key.preventDefault(); form.requestSubmit(); }
  });
}

function listenForChatKeyboard({ document, view, controller, listen, dismissConfirmation }: {
  document: Document; view: ChatElements; controller: ChatController; listen: Listen; dismissConfirmation: () => void;
}): void {
  const { confirmation, panel } = view;
  const onEscape = ({ key }: { key: KeyboardEvent }) => {
    key.preventDefault();
    if (!confirmation.hidden) dismissConfirmation();
    else controller.setOpen({ open: false });
  };
  // Only reached while focus is inside the panel (see the document keydown guard), so wrapping
  // happens exactly at the first/last visible enabled control.
  const trapTab = ({ key }: { key: KeyboardEvent }) => {
    const focusable = Array.from(panel.querySelectorAll<HTMLElement>('button:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]'))
      .filter(candidate => !candidate.closest('[hidden]'));
    const first = focusable[0];
    const last = focusable.at(-1);
    if (document.activeElement !== (key.shiftKey ? first : last)) return;
    key.preventDefault();
    (key.shiftKey ? last : first)?.focus();
  };
  listen(document, 'keydown', event => {
    if (!controller.getState({}).open || !panel.contains(document.activeElement)) return;
    const key = event as KeyboardEvent;
    if (key.key === 'Escape') { onEscape({ key }); return; }
    if (key.key === 'Tab') trapTab({ key });
  });
}

function installChatListeners({ view, document, element, copy, controller, focusEntry }: {
  view: ChatElements; document: Document; element: HTMLElement; copy: VanillaChatCopy;
  controller: ChatController; focusEntry: ReturnType<typeof createChatFocus>['focusEntry'];
}): (() => void)[] {
  const { suggestionEntries, input, fab, close, reset, confirm, confirmation, keep, stop } = view;
  const listeners: (() => void)[] = [];
  const listen = (target: EventTarget, type: string, handler: EventListener) => {
    target.addEventListener(type, handler);
    listeners.push(() => target.removeEventListener(type, handler));
  };
  suggestionEntries.forEach(({ text, button }) => listen(button, 'click', () => {
    input.value = text;
    renderChatChrome({ view, copy, state: controller.getState({}) });
    input.focus();
  }));
  listen(input, 'input', () => renderChatChrome({ view, copy, state: controller.getState({}) }));
  listen(fab, 'click', () => controller.setOpen({ open: !controller.getState({}).open }));
  listen(close, 'click', () => controller.setOpen({ open: false }));
  listen(reset, 'click', () => {
    if (controller.getState({}).messages.length === 0 && input.value.length === 0) {
      controller.reset({}); input.focus(); return;
    }
    confirm.textContent = controller.getState({}).messages.length === 0 ? copy.confirmDraft ?? copy.confirm : copy.confirm;
    confirmation.hidden = false; keep.focus();
  });
  const dismissConfirmation = () => { confirmation.hidden = true; reset.focus(); };
  listen(keep, 'click', dismissConfirmation);
  listen(confirm, 'click', () => { confirmation.hidden = true; input.value = ''; controller.reset({}); input.focus(); });
  listen(stop, 'click', () => controller.cancel({}));
  listenForComposerInput({ document, view, controller, listen });
  listenForChatKeyboard({ document, view, controller, listen, dismissConfirmation });
  listen(element, 'jini-chat-open', () => {
    controller.setOpen({ open: true });
    focusEntry({ busy: controller.getState({}).busy });
  });
  return listeners;
}

/**
 * Mounts a DOM-only chat panel. Native buttons/forms supply keyboard semantics;
 * explicitly opened dialogs trap focus, restore the bubble on close and announce settled replies.
 * Restored panels leave page focus alone. Streaming markdown is rendered at most once per frame.
 * All listeners, scheduled page effects and runs belong to this mount and are disposed.
 * Markdown is an injected host capability; no framework or icon font enters this graph.
 */
export function mountVanillaChat(args: MountVanillaChatArgs, options: { initialOpen?: boolean } = {}) {
  const { document, element, copy } = args;
  const dom = createChatElementFactory({ document });
  const view = mountChatElements({ args, document, element, copy, dom });
  const transcript = createChatTranscript({ view, dom, args });
  const focus = createChatFocus({ view });
  const renderer = createChatRenderer({ view, document, copy, focus, transcript, args });
  const controller = createVanillaChatController({ ...args, onChange: renderer.render });
  const listeners = installChatListeners({ view, document, element, copy, controller, focusEntry: focus.focusEntry });
  controller.setOpen({ open: options.initialOpen ?? controller.getState({}).open });
  renderer.initialize();
  element.dataset.chatMounted = 'true';
  element.dispatchEvent(new (document.defaultView?.Event ?? Event)('jini-chat-mounted'));
  return {
    controller,
    unmount(_input: Record<string, never> = {}, _opts = {}) {
      listeners.forEach(dispose => dispose());
      renderer.cancelFrame();
      delete element.dataset.chatMounted;
      controller.dispose({});
      view.shell.remove();
    },
  };
}
