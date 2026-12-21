import { useEffect, useState } from 'react';

export interface ChatPersonalCliToolsPort {
  enabled: boolean;
  busy?: boolean;
  error?: string | null;
  onChange(input: { enabled: boolean }): void;
}

const PATH = '/api/settings/personal-cli-tools';

async function readEnabled(response: Response): Promise<boolean> {
  if (!response.ok) throw new Error('PERSONAL_CLI_TOOLS_REQUEST_FAILED');
  const body: unknown = await response.json();
  // Ignore responses from hosts where this path serves a non-settings payload.
  if (!body || typeof body !== 'object' || !('enabled' in body) || typeof body.enabled !== 'boolean') {
    throw new Error('PERSONAL_CLI_TOOLS_RESPONSE_INVALID');
  }
  return body.enabled;
}

/** Read fresh state whenever the dialog opens. A host can supply its own authenticated settings port. */
export function usePersonalCliToolsSetting({ open, port, fetch = globalThis.fetch }: {
  open: boolean;
  port?: ChatPersonalCliToolsPort | undefined;
  fetch?: typeof globalThis.fetch | undefined;
}) {
  const [enabled, setEnabled] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    // Host-provided ports own request routing and app scope.
    if (!open || port) return;
    const controller = new AbortController();
    void fetch(PATH, { signal: controller.signal, cache: 'no-store' }).then(readEnabled).then(setEnabled).catch(() => {
      // Other chat hosts may omit the local daemon route. Only show an actionable switch after a read.
    });
    return () => controller.abort();
  }, [open, port, fetch]);

  async function save({ enabled: next }: { enabled: boolean }) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(PATH, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: next }),
      });
      setEnabled(await readEnabled(response));
    } catch {
      setError('PERSONAL_CLI_TOOLS_SAVE_FAILED: Could not save personal CLI settings.');
    } finally {
      setBusy(false);
    }
  }

  return port ?? (enabled === undefined ? undefined : { enabled, busy, error, onChange: save });
}
