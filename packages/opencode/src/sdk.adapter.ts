/** Use the version installed by the bundled host and expose only the client factory. */
export async function loadClient() {
  const { createOpencodeClient } = await import('@opencode-ai/sdk/v2');
  return { createOpencodeClient };
}
