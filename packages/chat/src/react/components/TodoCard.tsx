/**
 * @module TodoCard
 *
 * Renders a `TodoWrite`-style plan snapshot as a collapsible checklist.
 * Ported from OD's `components/ToolCard.tsx` (`TodoCard`, verified 0 OD
 * product references) with className/structure kept verbatim (`op-*`
 * classes — this package ships semantic markup, same convention as
 * `@jini-ai/ui`'s already-ported components; a host supplies CSS or imports
 * the optional `@jini-ai/chat/react/styles/todo-card.css`) and every
 * user-facing string wrapped in `useT()`.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { TodoItem } from '../../core/index.js';
import { useT } from '../hooks/context.js';
import { Icon } from './Icon.js';

export interface TodoCardProps {
  todos: TodoItem[];
  runStreaming?: boolean;
  onDismiss?: () => void;
  /** Whether the card starts open. Absent: open while work remains or the run is streaming. The user's own toggle always wins. */
  defaultExpanded?: boolean | undefined;
  /** Also announce the current step to screen readers when the card first appears. Set it only for a plan that just arrived, never for one restored from history; later changes are always announced. */
  announceOnMount?: boolean | undefined;
  useTHook?: typeof useT;
  useTodoAnnouncementHook?: typeof useTodoAnnouncement;
}

export function TodoCard({ todos, runStreaming, onDismiss, defaultExpanded, announceOnMount, useTHook = useT, useTodoAnnouncementHook = useTodoAnnouncement }: TodoCardProps) {
  const t = useTHook();
  const progress = todoProgress({ todos }, { runStreaming });
  const { inProgressTodo, done, allComplete } = progress;
  const [overrideExpanded, setOverrideExpanded] = useState<boolean | null>(null);
  const expanded = overrideExpanded ?? defaultExpanded ?? progress.defaultExpanded;
  const announcement = useTodoAnnouncementHook({ text: todoAnnouncement({ inProgressTodo, allComplete }, t) }, { announceOnMount });

  return (
    <div className={`op-card op-todo${expanded ? '' : ' op-todo-collapsed'}`}>
      <div className="op-card-head jini-op-todo-head">
        <TodoToggle
          expanded={expanded}
          done={done}
          total={todos.length}
          inProgressTodo={inProgressTodo}
          onToggle={() => setOverrideExpanded(!expanded)}
          t={t}
        />
        <TodoDismissButton onDismiss={onDismiss} allComplete={allComplete} t={t} />
      </div>
      <div className={`accordion-collapsible${expanded ? ' open' : ''}`}>
        <div className="jini-accordion-collapsible-inner">
          <ul className="jini-todo-list">
            {todos.map((todo, i) => (
              <li key={i} className={`todo-item todo-${todo.status}`}>
                <span className="jini-todo-check" aria-hidden>
                  {todoStatusGlyph({ status: todo.status })}
                </span>
                <span className="jini-todo-text">{todoLabel({ todo })}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
      {/* Always mounted: a live region added together with its text is often not spoken. */}
      <span className="jini-op-todo-announcement" aria-live="polite" aria-atomic="true" style={VISUALLY_HIDDEN}>
        {announcement}
      </span>
    </div>
  );
}

function TodoToggle({ expanded, done, total, inProgressTodo, onToggle, t }: {
  expanded: boolean; done: number; total: number; inProgressTodo: TodoItem | undefined; onToggle: () => void; t: ReturnType<typeof useT>;
}) {
  return (
    <button
      type="button"
      className="jini-op-todo-toggle"
      aria-expanded={expanded}
      onClick={() => onToggle()}
      title={expanded ? t('Collapse todos') : t('Expand todos')}
    >
      <span className="jini-op-icon" aria-hidden>
        ☐
      </span>
      <span className="op-title">{t('Todos')}</span>
      <span className="jini-op-meta">
        {done}/{total}
      </span>
      {!expanded && inProgressTodo ? <span className="jini-op-todo-current">{todoLabel({ todo: inProgressTodo })}</span> : null}
      <span className="jini-op-todo-chev" aria-hidden>
        {expanded ? <Icon name="chevron-down" size={11} /> : <Icon name="chevron-right" size={11} />}
      </span>
    </button>
  );
}

/** The "Done" action; only a fully completed list the host can dismiss shows it. */
function TodoDismissButton({ onDismiss, allComplete, t }: { onDismiss: (() => void) | undefined; allComplete: boolean; t: ReturnType<typeof useT> }) {
  if (!onDismiss || !allComplete) return null;
  return (
    <button type="button" className="jini-op-todo-done" onClick={() => onDismiss()} title={t('Dismiss')}>
      {t('Done')}
    </button>
  );
}

function todoProgress({ todos }: { todos: TodoItem[] }, { runStreaming = false }: { runStreaming?: boolean | undefined } = {}) {
  const hasPending = todos.some((todo) => todo.status === 'pending' || todo.status === 'in_progress');
  const defaultExpanded = todos.length > 0 && (hasPending || runStreaming);
  const inProgressTodo = todos.find((todo) => todo.status === 'in_progress');
  // Finished items only: a step still in progress is not done.
  const done = todos.filter((todo) => todo.status === 'completed').length;
  const allComplete = todos.length > 0 && done === todos.length;
  return { defaultExpanded, inProgressTodo, done, allComplete };
}

/** What a screen reader should hear about a plan: that all of it is done, else the step in progress. */
function todoAnnouncement({ inProgressTodo, allComplete }: { inProgressTodo: TodoItem | undefined; allComplete: boolean }, t: ReturnType<typeof useT>): string {
  if (allComplete) return t('All todos are done');
  return inProgressTodo ? t('Current todo: {todo}', { todo: todoLabel({ todo: inProgressTodo }) }) : '';
}

/**
 * The live region's content. It stays empty until the text differs from what the card mounted with,
 * so re-renders are silent and a card restored from history never speaks.
 */
function useTodoAnnouncement({ text }: { text: string }, { announceOnMount = false }: { announceOnMount?: boolean | undefined } = {}): string {
  const heard = useRef(announceOnMount ? '' : text);
  const [spoken, setSpoken] = useState('');
  useEffect(() => {
    if (text === heard.current) return;
    heard.current = text;
    setSpoken(text);
  }, [text]);
  return spoken;
}

// Inline, not in a stylesheet: a host that styles these cards itself must not see the text appear.
const VISUALLY_HIDDEN: CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
};

function todoLabel({ todo }: { todo: TodoItem }, _options = {}): string {
  return todo.status === 'in_progress' && todo.activeForm ? todo.activeForm : todo.content;
}

function todoStatusGlyph({ status }: { status: TodoItem['status'] }): string {
  switch (status) {
    case 'completed': return '✓';
    case 'in_progress': return '◐';
    case 'stopped': return '!';
    default: return '○';
  }
}
