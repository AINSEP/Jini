import {
  requireInputRecord, requireString, ToolInputError,
  type Principal, type RunRef, type ToolDescriptor, type ToolExecutionContext, type ToolRegistration,
} from '@jini-ai/core';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { csvDelimiters, isCsvDelimiter } from './csv.js';
import type { AttachmentReader, CsvDelimiter, FileOperationOptions, FileReader, FileReadRequest } from './contracts.js';

const idProperty = { type: 'string', minLength: 1 } as const;
const propertyNames: ReadonlySet<string> = new Set(['root', 'path', 'attachmentId', 'cursor', 'sheet', 'delimiter']);

export const fileReadToolDescriptor: ToolDescriptor = {
  id: 'read_file',
  description: 'Read a conversation attachment by its id or a relative file under a host-approved root. Returns bounded text, table rows, document pages or image metadata. Use nextCursor with the same file, sheet and delimiter; use the existing image prompt for visual content.',
  readOnly: true,
  sideEffects: 'none',
  metadata: {
    title: 'Read a file or attachment',
    search: { keywords: 'attachment upload file read text csv PDF Word Excel spreadsheet rows', queries: [
      'Read the CSV I attached to this conversation.',
      'What does this uploaded document say?',
    ] },
    approval: { class: 'read', confirmation: 'direct' },
  },
  inputSchema: {
    type: 'object', additionalProperties: false,
    oneOf: [{ required: ['attachmentId'] }, { required: ['root', 'path'] }],
    properties: {
      root: idProperty, path: idProperty, attachmentId: idProperty,
      cursor: { type: 'string', pattern: '^(0|[1-9][0-9]*)$' },
      sheet: { type: 'integer', minimum: 0, description: 'Zero-based Excel sheet index.' },
      delimiter: { type: 'string', enum: [...csvDelimiters], description: 'Override automatic CSV delimiter detection.' },
    },
  },
};

type RunAttachmentScope = (required: { run: RunRef; principal: Principal }, optional?: FileOperationOptions) =>
  AttachmentReader | undefined | Promise<AttachmentReader | undefined>;

type ToolDependencies = {
  reader: FileReader;
  policy: ToolRegistration['policy'];
  attachmentsForRun?: RunAttachmentScope;
};

function readPageOptions(input: Record<string, unknown>): { cursor?: string; sheet?: number } {
  const { cursor, sheet } = input;
  if (cursor !== undefined && typeof cursor !== 'string') {
    throw new ToolInputError({ message: 'Use nextCursor as a string from the preceding file page.' });
  }
  if (sheet !== undefined && !(typeof sheet === 'number' && Number.isSafeInteger(sheet) && sheet >= 0)) {
    throw new ToolInputError({ message: 'Use a non-negative Excel sheet index.' });
  }
  return { ...(cursor === undefined ? {} : { cursor }), ...(sheet === undefined ? {} : { sheet }) };
}

function readDelimiterOption(delimiter: unknown): { delimiter?: CsvDelimiter } {
  if (delimiter === undefined) return {};
  if (!isCsvDelimiter(delimiter)) {
    throw new ToolInputError({ message: 'Use a comma, semicolon, tab or pipe CSV delimiter.' });
  }
  return { delimiter };
}

function readRequest(raw: unknown): FileReadRequest {
  const input = requireInputRecord({ input: raw });
  for (const key of Object.keys(input)) {
    if (!propertyNames.has(key)) throw new ToolInputError({ message: 'Only attachmentId, root, path, cursor, sheet and delimiter are accepted. A conversationId selector is not allowed.' });
  }
  const options = { ...readPageOptions(input), ...readDelimiterOption(input.delimiter) };
  if (input.attachmentId === undefined) {
    return { root: requireString({ input, key: 'root' }), path: requireString({ input, key: 'path' }), ...options };
  }
  if (input.root !== undefined || input.path !== undefined) {
    throw new ToolInputError({ message: 'Choose attachmentId or root and path, not both.' });
  }
  return { attachmentId: requireString({ input, key: 'attachmentId' }), ...options };
}

async function scopedRead({ deps, ctx }: { deps: ToolDependencies; ctx: ToolExecutionContext }): Promise<unknown> {
  const request = readRequest(ctx.input);
  if (request.attachmentId === undefined) return deps.reader.read(request, { signal: ctx.signal });
  // A per-call lookup attaches authority to the executor's run and principal, not the model's input.
  const attachments = await orFallback<AttachmentReader | null | undefined>({
    work: () => deps.attachmentsForRun?.({ run: ctx.run, principal: ctx.principal }, { signal: ctx.signal }),
    fallback: null,
    step: 'file-processor conversation attachment scope',
  });
  ctx.signal.throwIfAborted();
  if (attachments === null) {
    return { ok: false, code: 'denied', message: 'The attachments for this conversation could not be opened.' };
  }
  return deps.reader.read(request, { signal: ctx.signal, ...(attachments === undefined ? {} : { attachments }) });
}

/** The host supplies the same admission policy it uses for its other read-only tools. */
export function buildFileReadTool(deps: ToolDependencies): ToolRegistration {
  return { descriptor: fileReadToolDescriptor, policy: deps.policy, handler: ctx => scopedRead({ deps, ctx }) };
}
