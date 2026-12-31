/** A provider's error text with the typed key taken out, in case the provider echoed it back. */
export function withoutKey({ message, apiKey }: { message: string; apiKey: string }): string {
  const key = apiKey.trim();
  return key ? message.split(key).join('[key hidden]') : message;
}
