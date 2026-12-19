import { setTimeout as delay } from 'node:timers/promises';
import { trimCharsEnd } from '@jini-ai/core/primitives';
import type { StreamingGuardedHttpClient } from '@jini-ai/platform/http/guarded';
import { VENDOR_API_BASE_URLS } from '../../providers.js';
import { readProviderJson } from '../image-batch.js';
import { withRequestInit } from '../openai-compatible.js';
import { fetchMediaOutbound, requireMediaGuardedFetch, requireMediaHttpClient } from '../outbound.js';
import { MediaProviderError, mediaTransportError } from '../provider-error.js';
import type { RenderContext, RenderResult, VendorAdapter } from '../types.js';
import { deepInfraSeed, requireDeepInfraCredential } from './deepinfra-shared.js';

const JOB_LIMIT = 64 * 1024;
const VIDEO_LIMIT = 200 * 1024 * 1024;
const DEADLINE_MS = 255_000;
const POLL_INTERVAL_MS = 5_000;
const ASPECTS: readonly string[] = ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3'];
const ACTIVE: readonly string[] = ['queued', 'pending', 'in_progress', 'processing', 'running'];
const COMPLETE: readonly string[] = ['completed', 'succeeded'];

interface Job {
  readonly id: string;
  readonly status: string;
  readonly percent?: number;
}

interface Submission {
  readonly authorization: string;
  readonly signal: AbortSignal;
}

function parseJob(value: unknown): Job {
  const job = value as { id?: unknown; status?: unknown; progress?: unknown } | null;
  // A job ID becomes one path segment and must survive round-tripping verbatim.
  if (typeof job?.id !== 'string' || !/^[\w-]{1,160}$/u.test(job.id)) {
    throw new MediaProviderError('invalid_job', 'DeepInfra returned an invalid video job ID.');
  }
  if (typeof job.status !== 'string') {
    throw new MediaProviderError('invalid_job', 'DeepInfra returned an invalid video job status.', job.id);
  }
  const progress = job.progress;
  const percent = typeof progress === 'number' && Number.isFinite(progress)
    ? Math.floor(Math.min(100, Math.max(0, progress))) : undefined;
  return { id: job.id, status: job.status, ...(percent === undefined ? {} : { percent }) };
}

function submissionBody(ctx: RenderContext): Record<string, unknown> {
  const size = ctx.size ?? '720p';
  const aspect = ctx.aspect ?? '16:9';
  if (size !== '720p' && size !== '1080p') throw new MediaProviderError('invalid_request', 'DeepInfra video size must be 720p or 1080p.');
  if (!ASPECTS.includes(aspect)) throw new MediaProviderError('invalid_request', 'DeepInfra video aspect ratio is unsupported.');
  return {
    model: ctx.wireModel,
    prompt: ctx.prompt,
    seconds: String(ctx.length ?? 5),
    size,
    aspect_ratio: aspect,
    seed: deepInfraSeed(ctx.seed),
    image_url: (ctx.imageRefs[0] ?? ctx.imageRef)?.dataUrl,
  };
}

function progressMessage(job: Job): string {
  const phase = job.status === 'queued' || job.status === 'pending' ? 'Queued' : 'Generating video';
  return phase + (job.percent === undefined ? '…' : ' · ' + job.percent + '%');
}

async function pollJob(ctx: RenderContext, url: string, first: Job, submission: Submission): Promise<void> {
  const httpClient = requireMediaHttpClient(ctx);
  const guardedFetch = requireMediaGuardedFetch(ctx);
  let job = first;
  while (!COMPLETE.includes(job.status)) {
    // Unknown states are terminal so a protocol change cannot poll a paid job indefinitely.
    if (!ACTIVE.includes(job.status)) {
      throw new MediaProviderError('job_failed', 'DeepInfra video generation ended with status ' + job.status.slice(0, 64) + '.');
    }
    ctx.onProgress?.(progressMessage(job));
    await delay(POLL_INTERVAL_MS, undefined, { signal: submission.signal });
    const resp = await fetchMediaOutbound({ url, timeoutMs: DEADLINE_MS, httpClient, guardedFetch }, {
      ...ctx, maxResponseBytes: JOB_LIMIT, init: withRequestInit(ctx, { headers: { authorization: submission.authorization }, signal: submission.signal }),
    });
    job = parseJob(await readProviderJson(resp, 'DeepInfra video poll', JOB_LIMIT));
    // Only the originally submitted job is authorized to supply the result.
    if (job.id !== first.id) throw new MediaProviderError('job_mismatch', 'DeepInfra returned a different video job ID while polling.');
  }
}

function requireStreamingClient(ctx: RenderContext): StreamingGuardedHttpClient {
  const client = requireMediaHttpClient(ctx);
  // Refuse before submitting a paid job if its eventual content cannot be streamed.
  if (!('withBody' in client) || typeof client.withBody !== 'function') {
    throw new MediaProviderError('invalid_request', 'DeepInfra video requires a streaming guarded HTTP client.');
  }
  return client as StreamingGuardedHttpClient;
}

async function collectVideo(body: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    // Guarded clients enforce their own cap during streaming. Also enforce the provider limit here.
    if (size > VIDEO_LIMIT) throw new MediaProviderError('size_limit', 'DeepInfra video exceeded the size limit.');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, size);
  if (size < 12 || bytes.toString('ascii', 4, 8) !== 'ftyp') {
    throw new MediaProviderError('invalid_response', 'DeepInfra returned an unsupported video format.');
  }
  return bytes;
}

async function downloadVideo(ctx: RenderContext, url: string, submission: Submission): Promise<Buffer> {
  ctx.onProgress?.('Downloading generated video…');
  const client = requireStreamingClient(ctx);
  return client.withBody({
    request: {
      url: url + '/content', method: 'GET', headers: { authorization: submission.authorization },
      idleTimeoutMs: DEADLINE_MS, totalDeadlineMs: DEADLINE_MS, maxResponseBytes: VIDEO_LIMIT, signal: submission.signal,
    },
    async consume({ status, body }) {
      if (status < 200 || status >= 300) {
        throw new MediaProviderError('provider_http', 'DeepInfra video download returned HTTP ' + status + '.');
      }
      return collectVideo(body);
    },
  }, { redirect: 'error' });
}

function jobFailure(cause: unknown, id: string, signal: AbortSignal): MediaProviderError {
  const error = cause instanceof MediaProviderError ? cause : mediaTransportError('DeepInfra video', cause, signal);
  return new MediaProviderError(error.code, error.message + ' Provider job ' + id + '. Check provider history before submitting again.', id, { cause });
}

async function completeVideo(ctx: RenderContext, url: string, job: Job, submission: Submission): Promise<RenderResult> {
  try {
    await pollJob(ctx, url, job, submission);
    const bytes = await downloadVideo(ctx, url, submission);
    return { bytes, jobId: job.id, providerNote: 'deepinfra/' + ctx.wireModel + ' · ' + job.id, suggestedExt: '.mp4' };
  } catch (cause) {
    throw jobFailure(cause, job.id, submission.signal);
  }
}

export const deepInfraVideoAdapter: VendorAdapter<Submission> = {
  requireCredential: requireDeepInfraCredential,
  transportError: (cause, ctx) => mediaTransportError('DeepInfra video submission', cause, ctx.signal),
  buildRequest({ ctx, credentials }) {
    requireStreamingClient(ctx);
    const body = JSON.stringify(submissionBody(ctx));
    const url = trimCharsEnd({ text: credentials.baseUrl || VENDOR_API_BASE_URLS.deepinfra, chars: '/' }) + '/videos';
    const deadline = AbortSignal.timeout(DEADLINE_MS);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, deadline]) : deadline;
    const authorization = 'Bearer ' + credentials.apiKey;
    ctx.onProgress?.('Submitting video job…');
    return {
      url, maxResponseBytes: JOB_LIMIT,
      init: withRequestInit(ctx, { method: 'POST', body, signal, headers: { authorization, 'content-type': 'application/json' } }),
      meta: { authorization, signal },
    };
  },
  async parseResponse({ resp, ctx, request }) {
    const body = await readProviderJson(resp, 'DeepInfra video submission', JOB_LIMIT);
    let job: Job;
    try {
      job = parseJob(body);
    } catch (cause) {
      // A valid ID is available even when the initial response has a malformed status.
      if (cause instanceof MediaProviderError && cause.jobId) throw jobFailure(cause, cause.jobId, request.meta.signal);
      throw cause;
    }
    return completeVideo(ctx, request.url + '/' + encodeURIComponent(job.id), job, request.meta);
  },
};
