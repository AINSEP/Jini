/** What a CLI prints as it starts, not why it failed: often the last stderr line when it dies early. */
const STARTUP_NOTICE = /^Reading (?:prompt|additional input) from stdin\b/i;

function resultError(text: string): string | undefined {
  try {
    const frame = JSON.parse(text) as { type?: unknown; is_error?: unknown; error?: unknown } | null;
    if (frame?.type === 'result' && frame.is_error === true && typeof frame.error === 'string') {
      return frame.error.trim() || undefined;
    }
  } catch { /* Incomplete structured output has no display reason. */ }
  return undefined;
}

export function displayDiagnosticText(line: string): string | undefined {
  const text = line.trim();
  if (!text || STARTUP_NOTICE.test(text)) return undefined;
  if (text.startsWith('{')) return resultError(text);
  if (/^\[\s*(?:[\[{"0-9-]|true\b|false\b|null\b|\])/.test(text)) return undefined;
  return text;
}

export function isDisplayDiagnostic(line: string): boolean {
  return displayDiagnosticText(line) !== undefined;
}
