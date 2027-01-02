import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';
import type { AgentEvent, ToolResultMediaBlock } from "@jini-ai/core/contracts/site/chat-core";
const RUNNING_TITLE_CLASS = ' shimmer-text';

/**
 * @module ToolCard
 *
 * Renders a single `tool_use` (optionally paired with its `tool_result`) as
 * an inline card. Lookup order: (1) a user-registered renderer
 * (`registerToolRenderer` — `packages/chat/src/react/tool-renderer-registry.ts`), (2) a
 * hardcoded family card for tools shipped with this package (TodoWrite /
 * Write / Edit / Read / Bash / Glob / Grep / WebFetch / WebSearch), (3) a
 * generic command/output fallback.
 *
 * Ported from OD's `components/ToolCard.tsx` (verified 0 OD product
 * references) — `op-*` classNames and structure kept verbatim (this package
 * ships unstyled semantic markup; a host supplies CSS), every user-facing
 * string wrapped in `useT()`. The legacy `AskUserQuestion` read-only-history
 * card and its `op-generic`-shaped answer-recovery parsing are intentionally
 * NOT ported: that mechanism only exists in OD's persisted chat history
 * pre-dating the `<question-form>` flow, which is out of scope for a fresh
 * `@jini-ai/chat-react` consumer — an unrecognized tool name (including
 * `AskUserQuestion`) falls through to `GenericCard`, which is a correct,
 * generic rendering for it.
 */
import { createContext, useContext, useId, useMemo, useState, type ReactNode } from 'react';
import { COLLAPSED_DETAIL_MAX_CHARS, describeCollapsedToolCall, describeToolCallDetail, formatToolOutputForDisplay, humanizeToolName, isDelegatedWrapperToolName, isTodoWriteToolName, parseTodoWriteInput, redactUserText, showSafely, toRenderProps } from '../../core/index.js';
import { isCutToolInput } from '../../core/persisted-events.js';
import { useT, useToolRendererRegistry } from '../hooks/context.js';
import { useCopyToClipboard } from '../hooks/useCopyToClipboard.js';
import { isDeclinedResultContent } from './declined-result.js';
import type { ToolRendererRegistry } from '../tool-renderer-registry.js';
import { Icon } from './Icon.js';
import { isSafeLinkHref } from '@jini-ai/core/text';
import { ToolResultFiles } from './ToolResultFiles.js';
import { ToolResultTable } from './ToolResultTable.js';
import { TodoCard } from './TodoCard.js';
import { targetAtOffset, toolRowTarget, readableFailure } from './ToolCard.rules.js';
import { delegatedCall, toolPresentation } from '../../core/tool-presentation.js';

type ToolUseEvent = Extract<AgentEvent, { kind: 'tool_use' }>;
type ToolResultEvent = Extract<AgentEvent, { kind: 'tool_result' }>;

export interface ToolCardProps {
  report?: Pick<Logger, 'error'> | undefined;
  use: ToolUseEvent;
  result?: ToolResultEvent | undefined;
  /** Whether the owning run is still streaming. Forwarded to registered renderers via `status`. */
  runStreaming?: boolean;
  /** Whether the owning run reached a successful terminal status. A call with no result shows as failed either
   * way; this only picks the note that explains the missing result.
   * Previously: Whether the owning run reached a successful terminal status. Missing tool results in a succeeded run render as done.
   * That presentation could imply a tool finished when the run ended without a result. */
  runSucceeded?: boolean;
  /** Basenames known to exist in the host's project/workspace — gates the "open" affordance on file-shaped tools. Omit to always show it. */
  projectFileNames?: Set<string>;
  /** Lifts a basename up to the host so it can focus the matching tab in its own file viewer. */
  onRequestOpenFile?: (name: string) => void;
  /** A later call of the same tool in this turn succeeded (`retriedToolRowIds`): a failure shows a neutral "Retried" badge, not red. */
  retried?: boolean;
  /** Retry this failed call. A button shows under a failed card once the run has stopped; omit for none. */
  onRetry?: (() => void) | undefined;
}

/**
 * Read by `ErrorBadge` only. A context, not one more prop threaded through every family card,
 * because each card renders its own badge and all of them must agree.
 */
const RetriedContext = createContext(false);
/** The host's title for this call, read by the shared row head. */
const ToolTitleContext = createContext<string | undefined>(undefined);
const ToolDiagnosticsContext = createContext<ReactNode>(null);

/** A Jini registry tool id: dotted, lowercase, snake_case segments — `page.fill`, `daemon.db.vacuum`, `chat.send_message`. Never matches an agent-vendor tool name (`Bash`, `Write`, `mcp__jini__execute_delegated_tool`), which is the point — this is how a canonical delegated-tool event is told apart from everything else. */
const JINI_TOOL_ID_PATTERN = /^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/;

export function ToolCard({ use, result, runStreaming, runSucceeded, projectFileNames, onRequestOpenFile, retried = false, onRetry, report, useToolRendererRegistryHook = useToolRendererRegistry, useCopyToClipboardHook = useCopyToClipboard }: ToolCardProps & { useToolRendererRegistryHook?: typeof useToolRendererRegistry; useCopyToClipboardHook?: typeof useCopyToClipboard }) {
  const registry = useToolRendererRegistryHook();
  // Resolve vendor dialects for rendering only; tool ids and stored events stay intact.
  const presentation = toolPresentation(use);
  use = { ...use, ...presentation };
  const name = use.name;
  const card: CardProps = { input: use.input, result: result, runStreaming: runStreaming ?? false, runSucceeded: runSucceeded ?? false };
  const { content, diagnostics } = resolveToolCard({
    use, card, fileCtx: { projectFileNames, onRequestOpenFile }, registry, report,
  }, useCopyToClipboardHook);
  // Tagged once here, at the single dispatch point every branch below funnels through, rather than
  // in each of the dozen card variants — one place to keep correct, and every variant (including a
  // host's own custom-registered renderer) gets it automatically. `use.id` is this tool call's own
  // stable identifier (unique per call within a message), never reused, so this handle is never
  // ambiguous the way a repeated literal handle would be.
  return (
    <div data-agent-element={`tool-call-${use.id}`} data-agent-role="region" data-agent-label={`A ${humanizeToolName({ name: name }, { title: use.title })} tool call the AI made`}>
      <ToolTitleContext.Provider value={use.title}>
        <RetriedContext.Provider value={retried}>
          <ToolDiagnosticsContext.Provider value={diagnostics}>{content}</ToolDiagnosticsContext.Provider>
        </RetriedContext.Provider>
      </ToolTitleContext.Provider>
      <RetryOffer callId={use.id} onRetry={onRetry} result={result} runStreaming={card.runStreaming} retried={retried} />
    </div>
  );
}

/** While the run is live the assistant may still retry itself, or a later call may already have succeeded.
 * An unknown outcome needs verification before another execution. */
function offersRetry({ result, runStreaming, retried }: { result: ToolResultEvent | undefined; runStreaming: boolean; retried: boolean }, _optional: Record<string, never> = {}): boolean {
  return result?.isError === true && result.outcome !== 'unknown' && !runStreaming && !retried;
}

function RetryOffer({ callId, onRetry, ...call }: { callId: string; onRetry: (() => void) | undefined } & Parameters<typeof offersRetry>[0]) {
  return onRetry && offersRetry(call) ? <RetryCallButton callId={callId} onRetry={onRetry} /> : null;
}

/** Below the card, not in its head: the head is itself a button. */
function RetryCallButton({ callId, onRetry, useTHook = useT }: { callId: string; onRetry: () => void; useTHook?: typeof useT }) {
  const t = useTHook();
  return (
    <button type="button" className="jini-op-retry-call" data-agent-element={`tool-call-${callId}-retry`} data-agent-role="button" data-agent-label="Retry this failed tool call" onClick={onRetry}>
      {t('Retry')}
    </button>
  );
}

const CHOICE_TOOL_NAME = 'assistant_ask_choice';

/** Bare `assistant_ask_choice`, or `mcp__<server>__assistant_ask_choice` whose exact tool segment is it — never a suffix match (`my_assistant_ask_choice`). O(n) in the name. */
function isChoiceToolName({ name }: { name: string }, _optional: Record<string, never> = {}): boolean {
  if (name === CHOICE_TOOL_NAME) return true;
  if (!name.startsWith('mcp__')) return false;
  // The server segment is at least one character, so its closing `__` starts at index 6 or later.
  const separator = name.indexOf('__', 6);
  return separator !== -1 && name.slice(separator + 2) === CHOICE_TOOL_NAME;
}

/** A host translation, or the English default when the adapter has none (it echoes the key or returns ''). */
function translated({ t, key, fallback }: { t: ReturnType<typeof useT>; key: string; fallback: string }, _optional: Record<string, never> = {}): string {
  const text = t(key);
  return text === '' || text === key ? fallback : text;
}

function choiceFailureSentence(t: ReturnType<typeof useT>): string {
  return translated({ t, key: 'chat.toolCard.choiceFailed', fallback: "The assistant couldn't open the choice form. Ask it to try again." });
}

/** Build the redacted diagnostic on click so it stays out of the DOM and accessible names. */
function CopyToolDetails({ result, choice, useTHook = useT, useCopyToClipboardHook }: {
  result: ToolResultEvent; choice: boolean; useTHook?: typeof useT; useCopyToClipboardHook: typeof useCopyToClipboard;
}) {
  const t = useTHook();
  const { copied, copy } = useCopyToClipboardHook();
  const copyLabel = translated({ t, key: 'chat.toolCard.copyDetails', fallback: 'Copy details' });
  const copyDetails = () => {
    // The recorded result carries the incident ID. Copy the complete redacted result.
    const detail = describeToolCallDetail({ input: undefined, result }, { resultPresentation: 'copy-diagnostic', maxChars: Infinity });
    const fallback = () => choice ? choiceFailureSentence(t) : t('Failed without an error message.');
    void copy(detail.outputText ?? fallback());
  };
  return <div className="jini-op-card-detail">
    <button type="button" className="jini-op-copy-details" onClick={copyDetails}>{copied ? t('Copied') : copyLabel}</button>
    <span className="jini-message-copy-status" aria-live="polite">{copied ? t('Copied to clipboard') : ''}</span>
  </div>;
}

/**
 * A failed `assistant_ask_choice`. Failed tool protocol text (the choice schema, the assistant's own
 * inputs) is for the assistant to repair its call, not a user-facing explanation, so the row,
 * badge, collapsed reader and panel only ever get a safe projection carrying the plain sentence.
 * The redacted diagnostic is built on click (`CopyToolDetails`) and handed straight to the clipboard
 * hook — never rendered, logged, or stored in an attribute. The two representations stay separate so
 * a new renderer cannot accidentally publish the diagnostic.
 */
function FailedChoiceCard({ result, useTHook = useT }: { result: ToolResultEvent; useTHook?: typeof useT }) {
  const t = useTHook();
  const sentence = choiceFailureSentence(t);
  const safeResult: ToolResultEvent = { kind: 'tool_result', toolUseId: result.toolUseId, content: sentence, isError: true };
  const safeCall: CardProps = { input: undefined, result: safeResult, runStreaming: false, runSucceeded: false };
  return (
    <ExpandableCard className="jini-op-generic jini-op-choice-failed" call={safeCall} head={
      <>
        <ResultBadge result={safeResult} runStreaming={false} runSucceeded={false} />
        <span className="jini-op-sr-prefix">{`${t('Tool call')} · `}</span>
        <span className="op-title">{sentence}</span>
      </>
    }>
      <div className="jini-op-card-detail">
        <p className="jini-op-detail-note">{sentence}</p>
      </div>
    </ExpandableCard>
  );
}

interface ToolCardBodyArgs {
  report?: Pick<Logger, 'error'> | undefined;
  use: ToolUseEvent;
  card: CardProps;
  fileCtx: FileToolCtx;
  registry: ToolRendererRegistry;
}

function resolveToolCard(args: ToolCardBodyArgs, useCopyToClipboardHook: typeof useCopyToClipboard) {
  const { result } = args.card;
  if (!result?.isError) return { content: renderToolCardBody(args, null), diagnostics: null };
  const choice = isChoiceToolName({ name: args.use.name });
  const diagnostics = <CopyToolDetails result={result} choice={choice} useCopyToClipboardHook={useCopyToClipboardHook} />;
  // Classified on the normalized name and ahead of every registered or family renderer: a failed
  // choice's protocol text must not reach any renderer, including one a host registers later.
  const content = choice ? <FailedChoiceCard result={result} /> : renderToolCardBody(args, diagnostics);
  return { content, diagnostics };
}

type FamilyCardRender = (card: CardProps, fileCtx: FileToolCtx) => ReactNode;

// Hardcoded family cards for tools shipped with this package, keyed by every name each tool goes
// by. A `Map`, not an object literal, so a tool named `constructor`/`toString` can never resolve
// to an inherited `Object.prototype` member.
const FAMILY_CARDS: ReadonlyMap<string, FamilyCardRender> = new Map(
  ([
    [['Write', 'write', 'create_file'], (card, fileCtx) => <FileCard {...card} operation="Write" ctx={fileCtx} />],
    [['Edit', 'str_replace_edit'], (card, fileCtx) => <FileCard {...card} operation="Edit" ctx={fileCtx} />],
    [['Read', 'read_file'], (card, fileCtx) => <FileCard {...card} operation="Read" ctx={fileCtx} />],
    [['Bash'], (card) => <BashCard {...card} />],
    [['Glob', 'list_files'], (card) => <FilesystemSearchCard {...card} operation="files" />],
    [['Grep'], (card) => <FilesystemSearchCard {...card} operation="content" />],
    [['WebFetch', 'web_fetch'], (card) => <WebLookupCard {...card} operation="fetch" />],
    [['WebSearch', 'web_search'], (card) => <WebLookupCard {...card} operation="search" />],
    [['search_tools', 'mcp__jini__search_tools'], (card) => <CatalogToolCard {...card} operation="search" />],
    [['describe_tool', 'mcp__jini__describe_tool'], (card) => <CatalogToolCard {...card} operation="describe" />],
  ] satisfies [string[], FamilyCardRender][]).flatMap(([names, render]) => names.map((name) => [name, render] as const)),
);

/** A host-registered renderer's output, or `undefined` when none is registered, it renders nothing, or it throws (logged) — every one of those falls back to the built-in cards. */
function renderRegistered({ use, card, registry, report }: ToolCardBodyArgs): ReactNode {
  const custom = registry.get({ name: use.name });
  if (!custom) return undefined;
  try {
    const node = custom(toRenderProps({ use: use, result: card.result, runStreaming: card.runStreaming }, { runSucceeded: card.runSucceeded }));
    if (node !== undefined && node !== null && node !== false) return node;
  } catch (err) {
    const logger = report ?? createConsoleLogger({ prefix: '' });
    logger.error({ message: `[ToolCard] custom renderer for "${use.name}" threw; falling back` }, { error: err });
  }
  return undefined;
}

function renderToolCardBody(args: ToolCardBodyArgs, diagnostics: ReactNode): ReactNode {
  const custom = renderRegistered(args);
  if (custom !== undefined) return <>{custom}{diagnostics}</>;

  const { use, card, fileCtx } = args;
  const name = use.name;
  // The timeline folds correlated wrapper events. A remaining wrapper may be the only record of the call.
  if (isTodoWriteToolName({ name: name })) return <><TodoCard todos={parseTodoWriteInput({ input: use.input })} runStreaming={card.runStreaming} announceOnMount={card.runStreaming && !card.result} />{diagnostics}</>;
  // Jini tool ids are dotted and wrapper names are `execute_*delegated_tool`, so neither ever
  // collides with a family name — the search/describe cards can sit in the same table as the rest
  // even though they are looked up ahead of the Jini-id check below.
  const family = FAMILY_CARDS.get(name);
  if (family) return family(card, fileCtx);
  if (JINI_TOOL_ID_PATTERN.test(name) || isDelegatedWrapperToolName({ name: name })) {
    return <DelegatedToolCard name={name} {...card} />;
  }
  return <GenericCard name={name} {...card} />;
}

/**
 * The head every Jini/MCP/unknown tool row shares: status, "<Humanized Name>" (announced as
 * "Tool call · <Humanized Name>"), and the
 * target ({@link toolRowTarget}). One place, so a tool id the family table doesn't know (`content_post_update`,
 * `mcp__acme__theme_list_files`) still reads as a label and never as its raw name and JSON args.
 */
function ToolRowHead({ name, input, result, runStreaming, runSucceeded, useTHook = useT }: CardProps & { name: string } & { useTHook?: typeof useT }) {
  const t = useTHook();
  // Streaming deltas recreate result envelopes; parse only when the target's inputs change.
  // A failed event's payload describes the error even when it contains human-looking names.
  const resultContent = result?.content;
  const resultIsError = result?.isError;
  const target = useMemo(() => toolRowTarget({ input: input, resultContent: resultIsError ? undefined : resultContent }), [input, resultContent, resultIsError]);
  const summary = target ? headSummary({ text: target }) : undefined;
  const prefix = `${t('Tool call')} · `;
  const toolName = humanizeToolName({ name: name }, { title: useContext(ToolTitleContext) });
  const isRunning = runStreaming && !result;
  // Name and target each carry their full text as a tooltip: on a narrow dock the name truncates
  // first and the target is capped (styles.ts `.op-title`/`.op-meta`), so either can be cut.
  // The "Tool call · " prefix is visually hidden (owner bug 11-01: it took half a ~333px dock row, so
  // names read "Tool call · Cont…") but stays in the row's accessible name. The name's tooltip must
  // not repeat it: trees that read a child's title before its text announced "Tool call · Tool call ·".
  return (
    <>
      <ResultBadge result={result} runStreaming={runStreaming} runSucceeded={runSucceeded} />
      <span className="jini-op-sr-prefix">{prefix}</span>
      <span className={`op-title${isRunning ? RUNNING_TITLE_CLASS : ''}`} title={toolName}>{toolName}</span>
      {summary ? <span className="jini-op-meta jini-op-target" title={summary}>{summary}</span> : null}
    </>
  );
}

interface DelegatedToolCardProps extends CardProps {
  name: string;
}

/**
 * A card for one `page.*`/`daemon.db.*`/`chat.*`/… call — the canonical event
 * `delegated-tool-bridge.ts` emits, named after the real Jini tool id. Collapsed by default with a
 * title of the shape "Tool call · Page Fill · signup-name-input", matching every other card's
 * accordion pattern rather than the raw `execute_delegated_tool{"toolId":...,"input":{...}}` JSON
 * blob this replaces.
 */
function DelegatedToolCard({ name, input, result, runStreaming, runSucceeded }: DelegatedToolCardProps) {
  const wrapper = isDelegatedWrapperToolName({ name }) ? delegatedCall({ input }) : undefined;
  const toolId = wrapper?.name ?? name;
  // A stored stand-in keeps only the tool id beside its preview, so the preview is what can be shown.
  const args = wrapper ? wrapper.input ?? (isCutToolInput(input) ? input : undefined) : input;
  return (
    <ExpandableCard
      className="jini-op-jini-tool"
      call={{ input: args ?? {}, result: result, runStreaming: runStreaming, runSucceeded: runSucceeded }}
      head={<ToolRowHead name={toolId} input={args} result={result} runStreaming={runStreaming} runSucceeded={runSucceeded} />}
      after={<FileErrorDetail result={result} />}
    >
      <ToolCallDetail input={args ?? {}} result={result} runStreaming={runStreaming} runSucceeded={runSucceeded}>
        <ToolResultMedia result={result} />
      </ToolCallDetail>
    </ExpandableCard>
  );
}

/** The row every simple family card shares: status badge, a title (shimmering while the call runs when `shimmer`), optional meta, then the full call detail. */
function FamilyCard({ call, className, title, meta, shimmer = false, after, detailInput, children }: {
  call: CardProps; className: string; title: string; meta?: ReactNode; shimmer?: boolean; after?: ReactNode; detailInput?: unknown; children?: ReactNode;
}) {
  const isRunning = shimmer && call.runStreaming && !call.result;
  return (
    <ExpandableCard className={className} call={call} after={after} head={
      <>
        <ResultBadge result={call.result} runStreaming={call.runStreaming} runSucceeded={call.runSucceeded} />
        <span className={`op-title${isRunning ? RUNNING_TITLE_CLASS : ''}`}>{title}</span>
        {meta}
      </>
    }>
      {children}
      <ToolCallDetail input={detailInput ?? call.input} result={call.result} runStreaming={call.runStreaming} runSucceeded={call.runSucceeded} />
    </ExpandableCard>
  );
}

function CatalogToolCard({ operation, useTHook = useT, ...call }: CardProps & { operation: 'search' | 'describe'; useTHook?: typeof useT }) {
  const t = useTHook();
  const obj = (call.input ?? {}) as { query?: string; id?: string };
  const text = operation === 'search' ? obj.query : obj.id;
  return <FamilyCard call={call} className="jini-op-jini-tool" shimmer
    title={t(operation === 'search' ? 'Search tools' : 'Describe tool')}
    meta={text ? <span className="jini-op-meta">{text}</span> : null} after={<FileErrorDetail result={call.result} />} />;
}

interface FileToolCtx {
  projectFileNames?: Set<string> | undefined;
  onRequestOpenFile?: ((name: string) => void) | undefined;
}

function OpenInTabButton({ filePath, ctx, useTHook = useT }: { filePath: string; ctx: FileToolCtx } & { useTHook?: typeof useT }) {
  const t = useTHook();
  if (!ctx.onRequestOpenFile) return null;
  if (!filePath || filePath === '(unnamed)') return null;
  // `String.prototype.split` always returns a non-empty array, so `.pop()` on it can
  // never be `undefined` here — the `??` fallback TS's return type demands is dead code.
  const baseName = filePath.split('/').pop()!;
  if (!baseName) return null;
  if (ctx.projectFileNames && !ctx.projectFileNames.has(baseName)) return null;
  const open = ctx.onRequestOpenFile;
  return (
    <button type="button" className="jini-op-open" onClick={() => open(baseName)} title={t('Open {name} in a tab', { name: baseName })}>
      {t('Open')}
    </button>
  );
}

interface CardProps {
  input: unknown;
  result?: ToolResultEvent | undefined;
  runStreaming: boolean;
  runSucceeded: boolean;
}

type FileOperation = 'Write' | 'Edit' | 'Read';
interface FileInput {
  file_path?: string; filePath?: string; path?: string; content?: string;
  edits?: { old_string?: string; new_string?: string }[]; offset?: unknown; limit?: unknown;
}

function fileSummary({ operation, obj, file, t }: { operation: FileOperation; obj: FileInput; file: string; t: ReturnType<typeof useT> }): string {
  // Splitting a string always produces a nonempty array, even for the empty path.
  const baseName = file.split('/').pop()!;
  if (operation === 'Read') return targetAtOffset({ target: baseName, offset: obj.offset, limit: obj.limit }) ?? baseName;
  if (operation === 'Write') {
    const lines = typeof obj.content === 'string' ? obj.content.split('\n').length : null;
    return baseName + (lines !== null ? ` · ${t('{n} lines', { n: lines })}` : '');
  }
  const edits = Array.isArray(obj.edits) ? obj.edits.length : 1;
  return `${baseName} · ${edits} ${edits === 1 ? t('change') : t('changes')}`;
}

function FileCard({ operation, ctx, useTHook = useT, ...call }: CardProps & { operation: FileOperation; ctx: FileToolCtx; useTHook?: typeof useT }) {
  const t = useTHook();
  const obj = (call.input ?? {}) as FileInput;
  const file = obj.file_path ?? obj.filePath ?? obj.path ?? '(unnamed)';
  return (
    <FamilyCard call={call} className="jini-op-file" shimmer title={t(operation)}
      meta={<span className="jini-op-meta">{fileSummary({ operation, obj, file, t })}</span>}
      after={<FileErrorDetail result={call.result} />}>
      <div className="jini-op-card-detail jini-op-card-file-detail">
        <code className="jini-op-path">{file}</code>
        <OpenInTabButton filePath={file} ctx={ctx} />
      </div>
    </FamilyCard>
  );
}

function BashCard({ input, result, runStreaming, runSucceeded, useTHook = useT }: CardProps & { useTHook?: typeof useT }) {
  const t = useTHook();
  const obj = (input ?? {}) as { command?: string; description?: string };
  const command = obj.command ?? '';
  const desc = obj.description;
  const call = { input, result, runStreaming, runSucceeded };
  return <FamilyCard call={call} className="jini-op-bash" shimmer title={t('Bash')} meta={desc ? <span className="jini-op-meta jini-op-desc">{desc}</span> : null} detailInput={command} />;
}

function FilesystemSearchCard({ operation, useTHook = useT, ...call }: CardProps & { operation: 'files' | 'content'; useTHook?: typeof useT }) {
  const t = useTHook();
  const obj = (call.input ?? {}) as { pattern?: string; path?: string };
  return <FamilyCard call={call} className="jini-op-search" title={t(operation === 'files' ? 'Search files' : 'Search content')}
    meta={<span className="jini-op-meta">
      {obj.pattern ?? (operation === 'files' ? '*' : '')}
      {obj.path ? ` in ${obj.path}` : ''}
    </span>} />;
}

function WebLookupCard({ operation, useTHook = useT, ...call }: CardProps & { operation: 'fetch' | 'search'; useTHook?: typeof useT }) {
  const t = useTHook();
  const obj = (call.input ?? {}) as { url?: string; query?: string };
  const text = operation === 'fetch' ? obj.url : obj.query;
  return <FamilyCard call={call} className="jini-op-web" title={t(operation === 'fetch' ? 'Fetch' : 'Search')}
    meta={<span className="jini-op-meta">{text ?? ''}</span>} />;
}

/** Any tool this package has no family card for — an MCP tool, or a card tool such as `assistant_ask_choice` whose form renders elsewhere in the turn. The row still opens to the full call. */
function GenericCard({ name, input, result, runStreaming, runSucceeded }: CardProps & { name: string }) {
  return (
    <ExpandableCard
      className="jini-op-generic"
      call={{ input: input, result: result, runStreaming: runStreaming, runSucceeded: runSucceeded }}
      head={<ToolRowHead name={name} input={input} result={result} runStreaming={runStreaming} runSucceeded={runSucceeded} />}
      after={<ToolResultMedia result={result} />}
    >
      <ToolCallDetail input={input} result={result} runStreaming={runStreaming} runSucceeded={runSucceeded} />
    </ExpandableCard>
  );
}

/**
 * The one row shell every card shares: a real `<button>` head (Enter/Space toggle it) that reports
 * `aria-expanded` and points `aria-controls` at its panel. The panel's `children` mount only while
 * open: a long chat mounts hundreds of collapsed rows, and keeping every full detail mounted made a
 * 38-message chat carry ~13k DOM nodes and 3.45 MB of hidden text. Collapsed, the card holds one
 * screen-reader node outside the collapsed panel with the call's capped gist instead, so a
 * `page.*` DOM reader can inspect the same public text without anyone clicking.
 * `after` renders outside the panel, for content that must stay visible collapsed (an error, media).
 */
function ExpandableCard({ className, head, after, call, children }: { className: string; head: ReactNode; after?: ReactNode; call: CardProps; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const diagnostics = useContext(ToolDiagnosticsContext);
  return (
    <div className={`op-card ${className}`}>
      <button type="button" className="op-card-head" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((o) => !o)}>
        {head}
        <span className="jini-op-expand-chev" aria-hidden>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={11} />
        </span>
      </button>
      <div id={panelId} className={`accordion-collapsible${open ? ' open' : ''}`}>
        {open ? <div className="jini-accordion-collapsible-inner">{children}{diagnostics}</div> : null}
      </div>
      {open ? null : <CollapsedReaderText call={call} />}
      {after}
    </div>
  );
}

/** The collapsed row's stand-in for its panel — see {@link ExpandableCard} and `describeCollapsedToolCall`. */
function CollapsedReaderText({ call }: { call: CardProps }) {
  const input = call.input;
  const resultContent = call.result?.content;
  const resultIsError = call.result?.isError ?? false;
  // Streaming deltas recreate envelopes; only changed reader text needs formatting/redaction.
  // Run state explains a missing result, but cannot change the text of a recorded result.
  const runStreaming = !call.result && call.runStreaming;
  const runSucceeded = !call.result && call.runSucceeded;
  const text = useMemo(() => describeCollapsedToolCall(
    { input, result: resultContent === undefined ? undefined : { content: resultContent, isError: resultIsError } },
    { runStreaming, runSucceeded },
  ), [input, resultContent, resultIsError, runStreaming, runSucceeded]);
  return <span className="jini-op-card-reader-text jini-op-sr-prefix">{text}</span>;
}

/** The call's input, its result (or why there is none), and any extra `children` — see `describeToolCallDetail` for the redaction and formatting rules. */
function ToolCallDetail({ input, result, runStreaming, runSucceeded, children, useTHook = useT }: CardProps & { children?: ReactNode } & { useTHook?: typeof useT }) {
  const t = useTHook();
  // Only mounted on expansion: keep the compact preview cheap without losing any of the stored
  // call when the person opens it. The core formatter still owns formatting and secret redaction.
  const detail = describeToolCallDetail({ input: input, result: result }, { runStreaming: runStreaming, runSucceeded: runSucceeded, maxChars: Infinity });
  // File links and tables parse JSON, while `outputText` may be the readable (non-JSON) form of the
  // same result. Give them the JSON, through the same redactor.
  const outputData = showSafely({ text: result ? formatToolOutputForDisplay({ text: result.content }) : null, redact: redactUserText, maxChars: Infinity });
  return (
    <div className="jini-op-card-detail">
      {detail.inputText !== null ? <pre className="jini-op-command jini-op-input">{detail.inputText}</pre> : null}
      {detail.outputText !== null ? <ToolOutput text={detail.outputText} data={outputData} failed={result?.isError === true} tabular={result?.outcome !== 'unknown'} t={t} /> : null}
      {detail.noteKey !== null ? <p className="jini-op-detail-note">{t(detail.noteKey)}</p> : null}
      {children}
    </div>
  );
}

/** A failed result: neutral "Retried" when a later call of the same tool succeeded, else red. */
function ErrorBadge({ result, useTHook = useT }: { result: ToolResultEvent } & { useTHook?: typeof useT }) {
  const t = useTHook();
  if (useContext(RetriedContext))
    return (
      <span className="jini-op-status jini-op-status-retried" title={t('Retried')}>
        <Icon name="retry" size={14} />
      </span>
    );
  return (
    <span className="jini-op-status op-status-error" title={describeToolCallDetail({ input: null, result }, { maxChars: COLLAPSED_DETAIL_MAX_CHARS }).outputText ?? t('Error')}>
      <Icon name="close" size={14} />
    </span>
  );
}

/** Only an interruption is known to have gone wrong; an unconfirmed outcome is not shown as a failure. */
function UnsettledBadge({ interrupted, useTHook = useT }: { interrupted: boolean; useTHook?: typeof useT }) {
  const t = useTHook();
  const tone = interrupted ? 'op-status-error' : 'jini-op-status-unknown';
  return (
    <span className={`jini-op-status ${tone}`} title={interrupted ? t('Interrupted') : t('Outcome unknown')}>
      <Icon name="close" size={14} />
    </span>
  );
}

function ResultBadge({ result, runStreaming, runSucceeded, useTHook = useT }: { result?: ToolResultEvent | undefined; runStreaming: boolean; runSucceeded: boolean } & { useTHook?: typeof useT }) {
  const t = useTHook();
  if (!result && runStreaming)
    return (
      <span className="jini-op-status jini-op-status-running" title={t('Running')}>
        <Icon name="spinner" size={14} />
      </span>
    );
  // A successful run does not establish a result for each individual call.
  if (!result || result.outcome === 'unknown') return <UnsettledBadge interrupted={!result && !runSucceeded} useTHook={useTHook} />;
  // A refusal is the person's choice: it wins over success and over a batch's error flag.
  if (isDeclinedResultContent({ content: result.content })) return (
    <span className="jini-op-status jini-op-status-declined" title={t('Cancelled')}>
      <Icon name="close" size={14} />
    </span>
  );
  if (result.isError) return <ErrorBadge result={result} />;
  return (
    <span className="jini-op-status jini-op-status-ok" title={t('Done')}>
      <Icon name="check" size={14} />
    </span>
  );
}

/**
 * Renders the `image` blocks a tool result's `media` field carries — the one media type this slice
 * proves end to end (`ToolResultMediaBlock`'s `text` arm is never collected into `media` in the
 * first place; see `@jini-ai/daemon`'s `tool-result-media.ts`, so there is nothing to render for
 * it). `null` for the overwhelming majority of results, which carry no `media` at all — every
 * existing card that renders this stays visually unchanged.
 *
 * Styled only with an inline `max-width` safety net, not a class-driven layout: this package ships
 * unstyled semantic markup (this module's own header) and a host supplies CSS via `.op-media`/
 * `.op-media-image`. Without the inline rule, a handler-supplied image at its native pixel size
 * could blow out the card's width before any host stylesheet loads.
 */
function ToolResultMedia({ result }: { result?: ToolResultEvent | undefined }) {
  const blocks = result?.media;
  if (!blocks || blocks.length === 0) return null;
  const images = blocks.filter((block): block is ToolResultImage => block.type === 'image');
  if (images.length === 0) return null;
  return (
    <div className="jini-op-media">
      {images.map((block, index) => <ToolResultImageFigure key={index} block={block} />)}
    </div>
  );
}

type ToolResultImage = Extract<ToolResultMediaBlock, { type: 'image' }>;

/** http(s) or a same-site path; never `//host`, `javascript:` or `data:` from a reference. */
const SAFE_IMAGE_URL = /^(?:https?:\/\/|\/(?!\/))/iu;

/**
 * Where the `<img>` loads from: inline bytes as a data URI, or a reference the daemon saved to the
 * host's media store (`ToolResultImageReference`). Inline bytes win when a block carries both
 * (the types forbid it, but events arrive from the wire): they need no request and cannot be
 * refused. A reference whose `url` is not a safe target has no bytes to fall back to, so it renders
 * nothing rather than an image from anywhere.
 */
function toolImageSource({ block }: { block: ToolResultImage }): string | undefined {
  if (block.data !== undefined) return `data:${block.mimeType};base64,${block.data}`;
  return SAFE_IMAGE_URL.test(block.url) ? block.url : undefined;
}

/**
 * One tool image: captioned by its `title` (also the alt text) and linked to its `href` in a new
 * tab, so a picture a tool just saved opens full size. The href is tool output, so it gets the same
 * safe-target rule as chat links (`Markdown.tsx`); `javascript:`/`data:` stays an unlinked image.
 */
function ToolResultImageFigure({ block }: { block: ToolResultImage }) {
  const source = toolImageSource({ block });
  if (source === undefined) return null;
  const img = (
    <img
      className="jini-op-media-image"
      src={source}
      alt={block.title ?? ''}
      // A saved image loads only when its card scrolls into view; inline bytes are already here.
      loading={block.data === undefined ? 'lazy' : undefined}
      style={{ maxWidth: '100%', height: 'auto', display: 'block' }}
    />
  );
  const linked = block.href !== undefined && isSafeLinkHref({ href: block.href }) && !block.href.startsWith('#')
    ? <a className="jini-op-media-link" href={block.href} target="_blank" rel="noopener noreferrer">{img}</a>
    : img;
  if (block.title === undefined) return linked;
  return (
    // No host stylesheet styles op-media yet; reset the UA figure margin (40px sides) inline, like the img.
    <figure className="jini-op-media-figure" style={{ margin: 0 }}>
      {linked}
      <figcaption className="jini-op-media-caption">{block.title}</figcaption>
    </figure>
  );
}

/** A call's output. A failed one says so in words and in colour, not only on the head's badge. */
function ToolOutput({ text, data, failed, tabular = false, t }: { text: string; data?: string | null; failed: boolean; tabular?: boolean; t: ReturnType<typeof useT> }) {
  // An uncertain outcome may carry diagnostics instead of a confirmed result.
  if (!failed) return tabular
    ? <>
      <ToolResultFiles text={data ?? text} label={t('Download files')} />
      <ToolResultTable text={data ?? text} readableText={text} downloadLabel={t('Download CSV')} partialDownloadLabel={t('Download returned rows as CSV')}
        previewLabel={t('First 50 rows')} detailsLabel={t('Result details')} />
    </>
    : <pre className="op-output">{text}</pre>;
  return (
    <>
      <span className="jini-op-error-caption">{t('Error')}</span>
      <pre className="op-output op-output--error">{text}</pre>
    </>
  );
}

function FileErrorDetail({ result, useTHook = useT }: { result?: ToolResultEvent | undefined } & { useTHook?: typeof useT }) {
  const t = useTHook();
  if (!result?.isError) return null;
  // This block and the badge tooltip stay mounted even when collapsed. Share the reader's cap
  // and redactor so large failures cannot retain their full output in those alternate DOM sinks.
  const content = readableFailure({ content: result.content }) ?? t('Error');
  const detail = describeToolCallDetail({ input: null, result: { ...result, content } }, { maxChars: COLLAPSED_DETAIL_MAX_CHARS });
  return detail.outputText === null ? null : <ToolOutput text={detail.outputText} failed t={t} />;
}

/**
 * A head's one-line summary of an arbitrary argument. Heads stay mounted for every collapsed row,
 * and the fallback argument can be a 20k-char payload or a key, so it gets the reader text's
 * order: redact first (a cut could split a key past its pattern), then cap.
 */
function headSummary({ text }: { text: string }): string {
  return showSafely({ text, redact: redactUserText, maxChars: 200 }) ?? '';
}
