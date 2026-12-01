/** Preserve the raw admin routes' JSON bytes and headers; status validation stays with Response. */
export function jsonReply({ status, body }: { status: number; body: unknown }, _optional: Record<string, never> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}
