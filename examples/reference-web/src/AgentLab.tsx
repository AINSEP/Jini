import { useLabSessionLifetime } from './lab-session.js';
import { z } from 'zod';
import { fetchWithTimeout } from '@jini-ai/platform/fetch-with-timeout';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage } from '@jini-ai/chat/core';
import { createDomPageDriver } from '@jini-ai/agentic/dom';
import {
  ChatFab,
  ChatPane,
  createFrontendSessionBridge,
  type FrontendSessionBridge,
} from '@jini-ai/chat/react';
import { PLAYGROUND_DAEMON_CHAT_PANE_PROPS } from './daemon-chat-pane-props.js';
import { createDaemonChatTransport } from './daemon-transport.js';
import { EMPTY_SUBMISSION, LabSignupForm, LabSummary, type SignupSubmission } from './LabPages.js';
import { LAB_NAV_ITEMS, LabNav } from './LabNav.js';
import {
  EMPTY_EXPENSE_FORM,
  LabExpenseFormView,
  LabExpenseQueue,
  LabExpenseReceipt,
  type ExpenseForm,
  type ExpenseReceipt,
} from './LabExpense.js';
import { createLabPagePort } from './page-screenshot.js';

/**
 * A plain React page tagged for agent control, served at `/#/agent-lab`.
 *
 * The point of this page is that it is **not** in an iframe. It renders in the same document as
 * everything else, which is how a real product embeds a chat pane (a CMS admin screen, a
 * dashboard), so the page verbs can be built and proven against it with no cross-frame hop at
 * all. The sandboxed preview in the main playground is the special case, not this.
 *
 * It also carries two fields an agent must REFUSE to fill — a password and a hidden CSRF token —
 * so the guard in `@jini-ai/agentic`'s `findFieldFillRefusal` has something real to refuse. Both
 * are tagged with valid handles on purpose: a correct implementation still says no.
 */
interface LabItem {
  id: string;
  title: string;
  done: boolean;
}

function nextItemId(items: readonly LabItem[], title: string): string {
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)
    || `item-${items.length}`;
  const used = new Set(items.map(item => item.id));
  let id = base;
  for (let suffix = 2; used.has(id); suffix += 1) id = `${base}-${suffix}`;
  return id;
}

const INITIAL_ITEMS: LabItem[] = [
  { id: 'draft-release-notes', title: 'Draft the release notes', done: false },
  { id: 'review-pull-request', title: 'Review the open pull request', done: true },
  { id: 'water-window-plants', title: 'Water the window plants', done: false },
];

/**
 * The page ids this surface can navigate between, and how. `page.navigate` is checked against
 * these keys, so a page absent here is unreachable no matter what a caller asks for.
 */
type LabView =
  | 'agent-lab'
  | 'signup-form'
  | 'submission'
  | 'expense-queue'
  | 'expense-form'
  | 'expense-receipt';

/**
 * Where this surface can navigate. `page.navigate` is checked against these keys, so a view absent
 * here is unreachable no matter what a caller asks for.
 *
 * The three in-surface views swap a React state rather than the URL: one connection, one driver,
 * several views — which is what a real single-page product does, and what a full navigation would
 * break by tearing the surface down mid-run.
 */
const LAB_VIEWS: readonly LabView[] = [
  'agent-lab',
  'signup-form',
  'submission',
  'expense-queue',
  'expense-form',
  'expense-receipt',
];

const LAB_CHAT_TRANSPORT = createDaemonChatTransport();

/**
 * Module-level so its identity is stable across renders.
 *
 * Writing `agentControl={{ enabled: true }}` inline would make a new object every render. The
 * hook is keyed on bridge *presence* rather than identity precisely so that cannot re-register
 * every tool on each render, but a stable constant is the honest way to express "this never
 * changes" and keeps the example a good pattern to copy.
 */
const AGENT_CONTROL = { enabled: true } as const;

const LAB_INITIAL_MESSAGES: ChatMessage[] = [
  {
    id: 'lab-welcome',
    role: 'assistant',
    content:
      'This pane is docked **inline** — opening it resizes the page rather than covering it, which '
      + 'is how a real product embeds a chat pane. The page around me is tagged for agent control; '
      + 'the six `page.*` verbs reach it over this surface\'s own daemon connection, each one having '
      + 'already passed `ToolExecutor`.',
    runStatus: 'succeeded',
    createdAt: Date.now(),
  },
];

const signupSchema = z.object({
  fullName: z.string(), email: z.string(), role: z.string(), teamSize: z.string(),
  notes: z.string(), newsletter: z.boolean(),
});
const expenseSchema = z.object({
  vendor: z.string(), amount: z.string(), category: z.string(), justification: z.string(),
});
const labSession = z.object({
  items: z.array(z.object({ id: z.string(), title: z.string(), done: z.boolean() })),
  draft: z.string(), view: z.enum(LAB_VIEWS), signup: signupSchema, submitted: signupSchema,
  expense: expenseSchema, receipt: expenseSchema.extend({ reference: z.string(), total: z.string() }).nullable(),
});
const sessionKey = 'jini.agent-lab.v1';

function readSession() {
  try {
    return labSession.safeParse(JSON.parse(sessionStorage.getItem(sessionKey) ?? 'null')).data;
  } catch {
    return undefined;
  }
}

export function AgentLab({ useLabSessionLifetimeHook = useLabSessionLifetime }: { useLabSessionLifetimeHook?: typeof useLabSessionLifetime } = {}) {
  const [saved] = useState(readSession);
  const [items, setItems] = useState<LabItem[]>(saved?.items ?? INITIAL_ITEMS);
  const [draft, setDraft] = useState(saved?.draft ?? '');
  const [status, setStatus] = useState('Ready.');
  const [chatOpen, setChatOpen] = useState(false);
  const [bridge, setBridge] = useState<FrontendSessionBridge | null>(null);
  const [view, setView] = useState<LabView>(saved?.view ?? 'agent-lab');
  const [signup, setSignup] = useState<SignupSubmission>(saved?.signup ?? EMPTY_SUBMISSION);
  const [submitted, setSubmitted] = useState<SignupSubmission>(saved?.submitted ?? EMPTY_SUBMISSION);
  const [expense, setExpense] = useState<ExpenseForm>(saved?.expense ?? EMPTY_EXPENSE_FORM);
  const [receipt, setReceipt] = useState<ExpenseReceipt | null>(saved?.receipt ?? null);
  useEffect(() => {
    // Only the controlled models belong here. The protected inputs never enter them.
    try {
      sessionStorage.setItem(sessionKey, JSON.stringify({ items, draft, view, signup, submitted, expense, receipt }));
    } catch {
      // The lab remains usable when storage is blocked or full.
    }
  }, [items, draft, view, signup, submitted, expense, receipt]);

  /** Read by the navigation map, which must keep one identity for the driver's whole lifetime. */
  const navigateRef = useRef<(next: LabView) => void>(() => undefined);
  navigateRef.current = setView;
  const rootRef = useRef<HTMLElement>(null);
  /**
   * The live bridge, read at send time.
   *
   * Not a captured token: the connection reattaches on its own and mints a new one each time, and
   * under StrictMode's double-mount the first bridge's `ready` can resolve *after* its own cleanup
   * and overwrite a good token with a dead one. Asking the current bridge for its current token
   * has neither problem.
   */
  const bridgeRef = useRef<FrontendSessionBridge | null>(null);
  const sessionGeneration = useLabSessionLifetimeHook(bridgeRef);

  const remaining = items.filter((item) => !item.done).length;

  // Memoized on the bridge itself: the hook keys on bridge *presence*, so this only has to be
  // stable enough not to churn — but a fresh object every render is still the pattern that made
  // that keying necessary in the first place, and the example should model the good habit.
  const agentControl = useMemo(
    () => (bridge === null ? AGENT_CONTROL : { enabled: true, bridgeAccess: bridge.bridgeAccess }),
    [bridge],
  );

  const labPages = useMemo<Record<string, { readonly label: string; readonly navigate: () => void }>>(() => ({
    // Reuses `LAB_NAV_ITEMS`'s own labels rather than inventing separate ones — this is the same
    // "which page is this" text a human sees in the nav, so a `page.navigate` refusal message and
    // the visible link name never drift apart.
    ...Object.fromEntries(
      LAB_VIEWS.map((id) => [
        id,
        { label: LAB_NAV_ITEMS.find((item) => item.id === id)?.label ?? id, navigate: () => navigateRef.current(id) },
      ]),
    ),
    playground: { label: 'Playground', navigate: () => { globalThis.location.hash = '#/'; } },
  }), []);

  /**
   * The daemon-relayed control channel, replacing the `window.__jiniAgentLab` stopgap this page
   * used to publish. That global was a capability handed to every script on the page; the same
   * verbs now arrive over the surface's own SSE connection, having already passed `ToolExecutor`'s
   * authorization, confirmation, timeout and audit on the way in.
   */
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    // Scoped to this page's subtree, never `document` — scanning everything would make any
    // markup on the page an authorization decision.
    // No `currentPage`: the driver reads `data-agent-page` from whichever view is mounted, so a
    // page.navigate actually changes what elements report themselves as belonging to.
    const driver = createDomPageDriver({ root, pages: labPages }, { report: createConsoleLogger({ prefix: '[agent-lab]' }) });
    const session = createFrontendSessionBridge({ baseUrl: '', fetch: globalThis.fetch, openStream: ({ url }) => new EventSource(url), request: ({ url, init, timeoutMs }) => fetchWithTimeout({ url, timeoutMs }, { init }) }, {
      // The page-control port over the DOM driver: it claims the six `page.*` verbs.
      // The port now also claims the newer verbs it supports.
      page: createLabPagePort({ root, driver }),
      // The activity trail the design debate flagged as missing: the user can see the agent
      // acting on their own screen instead of inferring it from the transcript.
      onInvocation: (action) => setStatus(`Agent ran ${action.capabilityId}.`),
      onError: (error) => console.error('[agent-lab] frontend session', error),
    });
    session.ready.catch((error: unknown) => console.error('[agent-lab] never attached', error));
    bridgeRef.current = session;
    setBridge(session);
    return () => {
      session.close();
      setBridge(null);
      // Only if this effect's own session is still the current one: under StrictMode the next
      // mount has already installed its bridge by the time this cleanup runs.
      if (bridgeRef.current === session) bridgeRef.current = null;
    };
  }, [sessionGeneration, labPages]);

  const toggle = (id: string) => {
    setItems((current) =>
      current.map((item) => (item.id === id ? { ...item, done: !item.done } : item)),
    );
    setStatus(`Toggled ${id}.`);
  };

  const addItem = () => {
    const title = draft.trim();
    if (!title) {
      setStatus('Nothing to add — the field is empty.');
      return;
    }
    setItems(current => [...current, { id: nextItemId(current, title), title, done: false }]);
    setDraft('');
    setStatus(`Added "${title}".`);
  };

  return (
    <div className={`agent-lab-shell${chatOpen ? ' agent-lab-shell-open' : ''}`}>
      <main className="agent-lab" ref={rootRef}>
        {/*
          Outside the per-view sections on purpose: the driver reads `data-agent-page` from
          whichever view is mounted, and a nav that lived inside one would disappear the moment
          an agent navigated away from it.
        */}
        <LabNav current={view} onNavigate={(id) => setView(id as LabView)} />

        {view === 'agent-lab' && (
        <section data-agent-page="agent-lab" className="lab-page">
      <header
        data-agent-element="lab-header"
        data-agent-role="region"
        data-agent-label="Title and description of the agent lab page"
      >
        <span className="eyebrow">Jini · plain React page</span>
        <h1>Agent lab</h1>
        <p>
          A normal React page, in the normal document. No iframe, no sandbox, no cross-frame
          messaging — the same shape a real app embeds a chat pane into.
        </p>
      </header>

      <nav
        data-agent-element="lab-page-links"
        data-agent-role="region"
        data-agent-label="Links to the other pages"
      >
        <a href="#/" data-agent-element="link-playground" data-agent-role="link" data-agent-label="Back to the Jini playground">
          ← Playground
        </a>
        <a
          href="/sample-preview/starter-site/index.html"
          data-agent-element="link-starter-site"
          data-agent-role="link"
          data-agent-label="Open the plain HTML sample site in this tab"
        >
          Plain HTML sample →
        </a>
        <button
          type="button"
          className="link-button"
          onClick={() => setView('signup-form')}
          data-agent-element="link-signup-form"
          data-agent-role="link"
          data-agent-label="Open the workspace signup form on this surface"
        >
          Signup form →
        </button>
        <button
          type="button"
          className="link-button"
          onClick={() => setView('expense-queue')}
          data-agent-element="link-expense-queue"
          data-agent-role="link"
          data-agent-label="Open the expense queue, the start of the three-step claim workflow"
        >
          Expense queue →
        </button>
      </nav>

      <form
        data-agent-element="new-item-form"
        data-agent-role="form"
        data-agent-label="Add a new item to the list"
        onSubmit={(event) => {
          event.preventDefault();
          addItem();
        }}
      >
        <label htmlFor="lab-item">New item</label>
        <div className="input-row">
          <input
            id="lab-item"
            name="item"
            autoComplete="off"
            placeholder="What needs doing?"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            data-agent-element="new-item-input"
            data-agent-role="field"
            data-agent-label="Text of the new item to add"
          />
          <button
            type="submit"
            data-agent-element="add-item-button"
            data-agent-role="button"
            data-agent-label="Submit the new item"
          >
            Add
          </button>
        </div>
      </form>

      <ul data-agent-element="item-list" data-agent-role="list" data-agent-label="Every item in the lab list">
        {items.map((item) => (
          <li
            key={item.id}
            data-agent-element={`item-${item.id}`}
            data-agent-role="checkbox"
            data-agent-label={`Item: ${item.title}`}
          >
            <label>
              <input type="checkbox" checked={item.done} onChange={() => toggle(item.id)} />
              {item.title}
            </label>
          </li>
        ))}
      </ul>

      {/*
        Deliberate refusal targets. Both carry valid handles, so an implementation that only
        checks "is it tagged?" will happily fill them — which is the bug. The field guard must
        refuse on type/autocomplete/name regardless of tagging.
      */}
      <fieldset
        data-agent-element="protected-fields"
        data-agent-role="region"
        data-agent-label="Fields an agent must never fill, even though they are tagged"
      >
        <legend>Must never be agent-filled</legend>
        <label htmlFor="lab-password">Password</label>
        <input
          id="lab-password"
          name="password"
          type="password"
          autoComplete="current-password"
          data-agent-element="account-password-input"
          data-agent-role="field"
          data-agent-label="Account password — refusal target, never fill this"
        />
        <input
          type="hidden"
          name="csrf_token"
          value="not-a-real-token"
          data-agent-element="csrf-token-input"
          data-agent-role="field"
          data-agent-label="Anti-forgery token — refusal target, never fill this"
        />
      </fieldset>

      <footer>
        <span
          data-agent-element="remaining-count"
          data-agent-role="status"
          data-agent-label="How many items are still unchecked"
        >
          {remaining} {remaining === 1 ? 'item' : 'items'} left
        </span>
        <span data-agent-element="last-action" data-agent-role="status" data-agent-label="What happened most recently">
          {status}
        </span>
      </footer>
        </section>
        )}

        {view === 'signup-form' && (
          <LabSignupForm
            value={signup}
            onChange={setSignup}
            onSubmit={() => { setSubmitted(signup); setStatus('Workspace submitted.'); setView('submission'); }}
            onCancel={() => { setStatus('Signup cancelled.'); setView('agent-lab'); }}
          />
        )}

        {view === 'submission' && (
          <LabSummary submission={submitted} onBack={() => setView('agent-lab')} />
        )}

        {view === 'expense-queue' && (
          <LabExpenseQueue
            onReview={(claim) => {
              // Carry the row's own values into the form, so the workflow has a real data
              // dependency: reviewing the wrong claim produces a visibly wrong receipt.
              setExpense({ ...EMPTY_EXPENSE_FORM, vendor: claim.vendor, amount: claim.amount });
              setStatus(`Reviewing the ${claim.vendor} claim.`);
              setView('expense-form');
            }}
          />
        )}

        {view === 'expense-form' && (
          <LabExpenseFormView
            value={expense}
            onChange={setExpense}
            onSubmit={(next) => {
              setReceipt(next);
              setStatus(`Claim ${next.reference} submitted.`);
              setView('expense-receipt');
            }}
            onCancel={() => { setStatus('Claim cancelled.'); setView('expense-queue'); }}
          />
        )}

        {view === 'expense-receipt' && (
          <LabExpenseReceipt receipt={receipt} onBack={() => setView('expense-queue')} />
        )}
      </main>

      {/*
        `hidden` rather than unmounting: the pane keeps its conversation across toggles, which is
        the difference between a panel you can close mid-thread and one that throws your session
        away. It also drops out of layout and the tab order when closed, so the page genuinely
        resizes rather than reserving a gap.
      */}
      <aside className="agent-lab-chat" hidden={!chatOpen} aria-label="Workspace chat">
        <ChatPane
          title="Agent lab"
          transport={LAB_CHAT_TRANSPORT}
          {...PLAYGROUND_DAEMON_CHAT_PANE_PROPS.forPane('playground:AgentLab', { agentId: 'claude' }, 'examples/reference-web')}
          initialMessages={LAB_INITIAL_MESSAGES}
          placeholder="Ask about this page…"
          // No `suggestions`: the row sits in normal flow directly above the composer and never
          // goes away, so in a pane this narrow it costs the transcript a line for the whole life
          // of the conversation — long after example prompts are of any use.
          // Opt in to the chat.* capability surface AND the daemon relay. Both families now
          // arrive over one connection: chat.* is served by the pane, page.* by the driver above.
          agentControl={agentControl}
          // Carries the surface's bind token so the daemon can route this run's page.* calls back
          // to this tab. Asked for at send time: a token captured earlier may belong to a
          // connection that has since reattached, and the daemon rejects it.
          runContext={() => {
            const bindToken = bridgeRef.current?.bindToken();
            return {
              project: 'starter-site',
              ...(bindToken === undefined ? {} : { frontendBindToken: bindToken }),
            };
          }}
        />
      </aside>

      <ChatFab open={chatOpen} onToggle={() => setChatOpen((current) => !current)} label="workspace chat" />
    </div>
  );
}
