import { useRef, useState } from 'react';
import { copyToClipboard, type CopyToClipboardOptions } from '../../utils/copy-to-clipboard.js';

/** Busy state for one retry at a time, and a count of finished retries. */
export function useLoadRetry({ onRetry, retrying }: { onRetry: () => unknown; retrying: boolean }, _options = {}) {
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const busy = retrying || pending;
  const [wasBusy, setWasBusy] = useState(busy);
  const [attempt, setAttempt] = useState(0);
  if (wasBusy !== busy) {
    setWasBusy(busy);
    if (!busy) setAttempt(attempt + 1);
  }
  async function retry() {
    if (retrying || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    try {
      await onRetry();
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  return { busy, attempt, retry };
}

/** Copy a reference; the result belongs to the reference that was copied. */
export function useReferenceCopy({ ports }: { ports: CopyToClipboardOptions }, _options = {}) {
  const [result, setResult] = useState<{ id: string; copied: boolean } | null>(null);
  async function copy({ id }: { id: string }) {
    setResult({ id, copied: await copyToClipboard({ text: id }, ports) });
  }
  return { result, copy };
}
