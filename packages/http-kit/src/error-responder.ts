import { requestIncidents } from '@jini-ai/core/errors/request-incidents';
import type { ErrorRequestHandler } from 'express';
import { internalErrorMessage, type ReportRouteInternalError } from '@jini-ai/core/contracts/server';
import { reportRouteInternalError } from './internal-error.js';
import { createReporterRouteInternalError } from './reporter-internal-error.js';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';

const PARSER_REFUSALS: ReadonlyMap<string, Readonly<{ status: number; code: string; message: string }>> = new Map([
  ['route.path.invalid', { status: 400, code: 'BAD_REQUEST', message: 'Use a valid percent-encoded request path.' }],
  ['entity.parse.failed', { status: 400, code: 'BAD_REQUEST', message: 'Send a valid JSON request body.' }],
  ['request.size.invalid', { status: 400, code: 'BAD_REQUEST', message: 'Send a request body that matches its declared length.' }],
  ['entity.too.large', { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Send a smaller request body.' }],
  ['encoding.unsupported', { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Use a supported request body encoding.' }],
  ['charset.unsupported', { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Use a supported request body character set.' }],
]);

class RecordedResponseFailure extends Error {}

function parserType(error: unknown): string | undefined {
  // Read parser metadata only from ordinary data properties. Error objects may expose custom getters.
  if (!(error instanceof Error)) return undefined;
  if (error instanceof URIError && Object.getOwnPropertyDescriptor(error, 'status')?.value === 400) return 'route.path.invalid';
  const type: unknown = Object.getOwnPropertyDescriptor(error, 'type')?.value;
  return typeof type === 'string' ? type : undefined;
}

/** Own forwarded failures after all routes. Express owns closing a response after headers. */
export function createExpressErrorResponder(
  { reporter }: { reporter?: Pick<ErrorReporter, 'record'> | undefined },
  { step = 'Handle HTTP request' }: { step?: string } = {},
): ErrorRequestHandler {
  const report: ReportRouteInternalError = reporter ? createReporterRouteInternalError({ reporter: {
    record(input, options) {
      const errorId = requestIncidents()?.get(input.error as object);
      return errorId ? { errorId } : reporter.record(input, options);
    },
  } }) : reportRouteInternalError;
  return (error: unknown, req, res, next): void => {
    if (error instanceof RecordedResponseFailure) { next(error); return; }
    const type = parserType(error);
    if (type === 'request.aborted' && req.aborted) return;
    const parser = PARSER_REFUSALS.get(type ?? '');
    if (parser && !res.headersSent) {
      const { status, code, message } = parser;
      res.status(status).json({ error: { code, message } });
      return;
    }
    const safe = report({ report: { error }, logSource: step, message: internalErrorMessage({ method: req.method }) }, { incidentReference: true });
    if (res.headersSent) {
      // The default tail only needs a signal to close the socket. Keep the already-recorded cause private.
      next(new RecordedResponseFailure('HTTP response failed after sending headers'));
      return;
    }
    if (!res.destroyed) res.status(500).json({ error: safe });
  };
}
