/** What a CLI prints as it starts, not why it failed: often the last stderr line when it dies early. */
const STARTUP_NOTICE = /^Reading (?:prompt|additional input) from stdin\b/;

const STARTUP_NOTICE = /^Reading (?:prompt|additional input) from stdin\b/i;

export function isDisplayDiagnostic(line: string): boolean {
  const text = line.trim();
  return text.length > 0 && !STARTUP_NOTICE.test(text) && !/^[{[]/.test(text);
}
