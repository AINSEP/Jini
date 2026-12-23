import type { TurnContentChange } from './turn-change-receipts.js';

/** An exact binary value retained by the receipt independently of project revision history. */
export interface TurnBinaryContent {
  readonly sha256: string;
  readonly size: number;
  readonly blob: Blob;
}

export type TurnContentIdentity = string | null | Pick<TurnBinaryContent, 'sha256' | 'size'>;
export type TurnContentValue = string | null | TurnBinaryContent;

/** Undefined means binary: the same rule that makes target.snapshot() refuse a file, plus an embedded
 * NUL, which capture evidence also treats as binary. */
export function decodeTurnText(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export async function captureBinaryContent(bytes: Uint8Array): Promise<TurnBinaryContent> {
  // Hash the same copy that the receipt will retain, even if the source reuses its buffer.
  const copy = Uint8Array.from(bytes);
  const blob = new Blob([copy]);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', copy));
  const sha256 = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return Object.freeze({ sha256, size: blob.size, blob });
}

function isBinary<T extends TurnContentIdentity>(value: T | undefined): value is Extract<T, object> {
  return typeof value === 'object' && value !== null;
}

export function sameTurnContent(left: TurnContentIdentity | undefined, right: TurnContentIdentity): boolean {
  if (isBinary(left) && isBinary(right)) return left.sha256 === right.sha256 && left.size === right.size;
  return left === right;
}

export function contentChange(id: string, before: TurnContentValue, after: TurnContentValue): TurnContentChange {
  const beforeBinary = isBinary(before) ? before : undefined;
  const afterBinary = isBinary(after) ? after : undefined;
  return {
    id,
    before: typeof before === 'string' ? before : null,
    after: typeof after === 'string' ? after : null,
    ...(beforeBinary && { beforeBinary: Object.freeze({ ...beforeBinary }) }),
    ...(afterBinary && { afterBinary: Object.freeze({ ...afterBinary }) }),
  };
}

export function beforeContent(change: TurnContentChange): TurnContentValue {
  return change.beforeBinary ?? change.before;
}

export function afterContent(change: TurnContentChange): TurnContentValue {
  return change.afterBinary ?? change.after;
}
