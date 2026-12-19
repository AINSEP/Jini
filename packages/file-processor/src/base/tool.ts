import {
  arg, defineTool, requireInputRecord, requireString, ToolInputError,
  type Principal, type RunRef, type ToolExecutionContext, type ToolRegistration,
} from '@jini-ai/core';
import { orFallback } from '@jini-ai/core/errors/idioms';
import { csvDelimiters, isCsvDelimiter } from './csv.js';
import type { AttachmentReader, CsvDelimiter, FileOperationOptions, FileReader, FileReadRequest } from './contracts.js';

const readPurpose = 'Read the contents of a conversation attachment or a file in an approved folder.';
const propertyNames: ReadonlySet<string> = new Set(['root', 'path', 'attachmentId', 'cursor', 'sheet', 'delimiter']);

export const fileReadToolDescriptor = defineTool({
  id: 'read_file',
  purpose: readPurpose,
  description: [
    readPurpose,
    'Use when: You need text, document pages, or spreadsheet rows from an uploaded or accessible file.',
    "Don't use when: You need to see what an image looks like. Use the image already provided in the conversation.",
    'Arguments: Use the attachment id from this conversation, or an approved folder name and a path relative to it. To continue reading, pass nextCursor back with the same file, sheet and delimiter. Set delimiter only to override automatic CSV delimiter detection.',
    'Returns: The file name, type, size, and a page of text, document pages, table rows, or image dimensions when known.',
    'Side effects: Reads the file without changing it.',
    'Fails when: The file is missing, outside the allowed folders or conversation, unsupported, unreadable, or too large. A refusal includes a code and message.',
  ].join('\n'),
  inputExample: { root: 'workspace', path: 'reports/weekly.csv' },
  readOnly: true,
  sideEffects: 'none',
  metadata: {
    title: 'Read a file or attachment',
    search: { keywords: 'attachment upload file read text csv PDF Word Excel spreadsheet rows', queries: [
      'Read the CSV I attached to this conversation.',
      'What does this uploaded document say?',
      'Open the Excel workbook in the project and show me its rows.',
    ] },
    approval: { class: 'read', confirmation: 'direct' },
  },
  inputSchema: {
    type: 'object', additionalProperties: false,
    oneOf: [{ required: ['attachmentId'] }, { required: ['root', 'path'] }],
    properties: {
      root: arg.string({ description: 'Name of an approved folder.' }, { minLength: 1 }),
      path: arg.string({ description: 'File path relative to that folder.' }, { minLength: 1 }),
      attachmentId: arg.string({ description: 'Id of the uploaded file in this conversation.' }, { minLength: 1 }),
      cursor: arg.string({ description: 'The nextCursor value from the previous page of this file.' }, { pattern: '^(0|[1-9][0-9]*)$' }),
      sheet: arg.number({ description: 'Excel sheet number, starting at zero.' }, { integer: true, minimum: 0 }),
      delimiter: { type: 'string', enum: [...csvDelimiters], description: 'CSV delimiter that overrides automatic detection.' },
    },
  },
});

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
