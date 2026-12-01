/** Copy preview bytes into the response and cache only this versioned private image. */
export function previewImageResponse(required: { bytes: Uint8Array; contentType: string }): Response {
  return new Response(new Uint8Array(required.bytes), {
    status: 200,
    headers: {
      "Content-Type": required.contentType,
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
