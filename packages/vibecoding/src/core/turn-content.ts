import type { TurnContentChange } from './turn-change-receipts.js';

/** An exact binary value retained by the receipt independently of project revision history. */
export interface TurnBinaryContent {
  readonly sha256: string;
  readonly size: number;
  readonly blob: Blob;
}

export type TurnContentIdentity = string | null | Pick<TurnBinaryContent, 'sha256' | 'size'>;
export type TurnContentValue = string | null | TurnBinaryContent;

export async function captureBinaryContent(bytes: Uint8Array): Promise<TurnBinaryContent> {
  // Hash the same copy that the receipt will retain, even if the source reuses its buffer.
  const copy = Uint8Array.from(bytes);
  const blob = new Blob([copy]);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', copy));
  const sha256 = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return Object.freeze({ sha256, size: blob.size, blob });
}

function isBinary(value: TurnContentIdentity | undefined): value is Pick<TurnBinaryContent, 'sha256' | 'size'> {
  return typeof value === 'object' && value !== null;
}

export function sameTurnContent(left: TurnContentIdentity | undefined, right: TurnContentIdentity): boolean {
  if (isBinary(left) && isBinary(right)) return left.sha256 === right.sha256 && left.size === right.size;
  return left === right;
}

export function contentChange(id: string, before: TurnContentValue, after: TurnContentValue): TurnContentChange {
  const beforeBinary = before !== null && typeof before === 'object' ? before : undefined;
  const afterBinary = after !== null && typeof after === 'object' ? after : undefined;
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
