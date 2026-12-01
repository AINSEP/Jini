/**
 * @module TodoCard
 *
 * Renders a `TodoWrite`-style plan snapshot as a collapsible checklist.
 * Ported from OD's `components/ToolCard.tsx` (`TodoCard`, verified 0 OD
 * product references) with className/structure kept verbatim (`op-*`
 * classes — this package ships unstyled semantic markup, same convention as
 * `@jini-ai/ui`'s already-ported components; a host supplies CSS) and every
 * user-facing string wrapped in `useT()`.
 */
import { useState } from 'react';
import type { TodoItem } from '../../core/index.js';
import { useT } from '../hooks/context.js';
import { Icon } from './Icon.js';

export interface TodoCardProps {
  todos: TodoItem[];
  runStreaming?: boolean;
  useTHook?: typeof useT;
}

export function TodoCard({ todos, runStreaming, useTHook = useT }: TodoCardProps) {
  const t = useTHook();
  const { defaultExpanded, inProgressTodo, done } = todoProgress({ todos }, { runStreaming });
  const [overrideExpanded, setOverrideExpanded] = useState<boolean | null>(null);
  const expanded = overrideExpanded ?? defaultExpanded;

  return (
    <div className={`op-card op-todo${expanded ? '' : ' op-todo-collapsed'}`}>
      <div className="op-card-head jini-op-todo-head">
        <button
          type="button"
          className="jini-op-todo-toggle"
          aria-expanded={expanded}
          onClick={() => setOverrideExpanded(!expanded)}
          title={expanded ? t('Collapse todos') : t('Expand todos')}
        >
          <span className="jini-op-icon" aria-hidden>
            ☐
          </span>
          <span className="op-title">{t('Todos')}</span>
          <span className="jini-op-meta">
            {done}/{todos.length}
          </span>
          {!expanded && inProgressTodo ? <span className="jini-op-todo-current">{todoLabel({ todo: inProgressTodo })}</span> : null}
          <span className="jini-op-todo-chev" aria-hidden>
            {expanded ? <Icon name="chevron-down" size={11} /> : <Icon name="chevron-right" size={11} />}
          </span>
        </button>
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
    </div>
  );
}

function todoProgress({ todos }: { todos: TodoItem[] }, { runStreaming = false }: { runStreaming?: boolean | undefined } = {}) {
  const hasPending = todos.some((todo) => todo.status === 'pending' || todo.status === 'in_progress');
  const defaultExpanded = todos.length > 0 && (hasPending || runStreaming);
  const inProgressTodo = todos.find((todo) => todo.status === 'in_progress');
  const done = todos.filter((todo) => todo.status === 'completed' || todo.status === 'in_progress').length;
  return { defaultExpanded, inProgressTodo, done };
}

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
