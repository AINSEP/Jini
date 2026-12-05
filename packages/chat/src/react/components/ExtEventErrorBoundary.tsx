import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';
/**
 * @module ExtEventErrorBoundary
 *
 * Isolates one `kind: 'ext'` event group's renderer from the rest of the chat transcript.
 * `ext-event-renderer-registry.ts`'s renderers (a host's own, or a protocol package's like
 * `@jini-ai/agentic/a2ui`'s `A2uiSurfaceCard`) run inline during `MessageRow`'s render, over
 * agent-authored payloads — a malformed data-model binding, an unbounded recursive component
 * tree, or any other adversarial/unvalidated shape a renderer doesn't itself defend against can
 * throw during React's render phase. Before this module, there was no error boundary anywhere in
 * `packages/chat-react/src` or any host's `src` (verified by grep before writing this) — an
 * uncaught render-phase throw from a single message's ext event unmounts the entire chat React
 * root: blank page, lost transcript, lost draft. This confines that blast radius to the one
 * `<div>` the failing group would have occupied.
 *
 * React error boundaries must be class components (no Hook equivalent exists as of React 19).
 */
import { Component, createContext, useContext, type ErrorInfo, type ReactNode } from 'react';

export type ChatExtensionReporter = Pick<ErrorReporter, 'record'> & Partial<Pick<ErrorReporter, 'describe'>>;
const ChatExtensionReporterContext = createContext<ChatExtensionReporter | undefined>(undefined);

export function useChatExtensionReporter(): ChatExtensionReporter | undefined {
  return useContext(ChatExtensionReporterContext);
}

export interface ExtEventErrorBoundaryProps {
  report?: Pick<Logger, 'error'> | undefined;
  reporter?: Pick<ErrorReporter, 'record'> | undefined;
  /** The ext-event `name` this boundary wraps — surfaced in the fallback and passed to `onError`, so a host can tell which protocol/renderer failed. */
  name: string;
  /** Called once per catch, in addition to always rendering the built-in fallback — for a host that wants to log/report beyond what this module does on its own. */
  onError?: (error: Error, info: ErrorInfo) => void;
  children: ReactNode;
}

interface ExtEventErrorBoundaryState {
  failed: boolean;
  reference: string | undefined;
}

export class ExtEventErrorBoundary extends Component<ExtEventErrorBoundaryProps, ExtEventErrorBoundaryState> {
  /** Supplies the host reporter for extension rendering and action delivery. */
  static ReporterProvider({ reporter, children }: { reporter: ChatExtensionReporter; children: ReactNode }): ReactNode {
    return <ChatExtensionReporterContext.Provider value={reporter}>{children}</ChatExtensionReporterContext.Provider>;
  }

  override state: ExtEventErrorBoundaryState = { failed: false, reference: undefined };

  static getDerivedStateFromError(): ExtEventErrorBoundaryState {
    return { failed: true, reference: undefined };
  }

  static ownsRenderFailure({ errorBoundary }: { errorBoundary?: unknown }): boolean {
    return errorBoundary instanceof ExtEventErrorBoundary && errorBoundary.props.reporter !== undefined;
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // React already surfaces this in the dev console via its own error-boundary reporting; this
    // adds the ext-event `name` React's generic report has no way to know, and gives a host a
    // hook to route it into its own error reporting.
    const { reporter, report, onError, name } = this.props;
    const reference = orFallbackSync({
      work: () => reporter?.record({ error, step: 'Render chat extension', operation: 'chat.extension.render' }).receipt?.errorId,
      step: 'Report chat extension failure',
      fallback: undefined,
    });
    if (reference) this.setState({ reference });
    else orFallbackSync({
      work: () => (report ?? createConsoleLogger({ prefix: '' })).error({
        message: `[ExtEventErrorBoundary] ext event "${name}" failed to render: ${describeErrorForLog({ err: error })}`,
      }),
      step: 'Log chat extension failure',
      fallback: undefined,
    });
    orFallbackSync({ work: () => onError?.(error, info), step: 'Notify chat extension observer', fallback: undefined });
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="jini-ext-event-error" role="alert" data-ext-event-name={this.props.name}>
        {`"${this.props.name}" could not be displayed.`}
        {this.state.reference && <p>{this.state.reference}</p>}
      </div>
    );
  }
}
