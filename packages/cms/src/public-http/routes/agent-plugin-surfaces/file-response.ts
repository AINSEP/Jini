import type { RateLimiter, RouteInputContext } from "@jini-ai/core/contracts/server";

/** Internal file-route contract: both opt-ins are required to preserve the host's buffered wire. */
export interface BufferedFileRoute<Deps> {
  readonly method: "get";
  readonly path: string;
  readonly requestFacts: true;
  readonly bufferedReply: true;
  handle(required: { readonly raw: RouteInputContext; readonly deps: Deps }, optional: { readonly signal: AbortSignal }): Promise<Response>;
}

type FileReply = { readonly body: string | Uint8Array; readonly headers: Readonly<Record<string, string>> };
export const FILE_REFUSAL_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Type": "text/plain; charset=utf-8" };

function notFound(): Response {
  return new Response("Not found", { status: 404, headers: FILE_REFUSAL_HEADERS });
}

/** Fail closed before file I/O; redact limiter, containment and read faults alike. */
export async function fileResponse<Deps extends { readonly limiter: Pick<RateLimiter, "check"> }>({ raw, deps, rateLimitHeaders, readFile }: {
  readonly raw: RouteInputContext; readonly deps: Deps; readonly rateLimitHeaders: Readonly<Record<string, string>>;
  readonly readFile: (required: { raw: RouteInputContext; deps: Deps }) => Promise<FileReply | undefined>;
}): Promise<Response> {
  try {
    const key = raw.facts?.clientAddress;
    if (key === undefined) return notFound();
    const limit = await deps.limiter.check({ key });
    if (!limit.allowed) return new Response("Too many requests", { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds), ...rateLimitHeaders } });
    const file = await readFile({ raw, deps });
    if (!file) return notFound();
    const headers = new Headers(file.headers);
    if (typeof file.body === "string") {
      // Match res.send(string): default to HTML and replace only the first charset parameter.
      const bare = (headers.get("content-type") ?? "text/html").replace(/;\s*charset=[^;]*/i, "");
      headers.set("content-type", `${bare}; charset=utf-8`);
    }
    return new Response(file.body as BodyInit, { status: 200, headers });
  } catch {
    return notFound();
  }
}
