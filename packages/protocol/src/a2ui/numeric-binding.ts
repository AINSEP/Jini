import type { UpdateDataModelMessage } from './agent-to-renderer.js';
import type { A2uiInterpreter } from './interpreter.js';
import { getAtPointer, parsePointerTokens } from './json-pointer.js';

function bindingPath({ binding }: { binding: unknown }, _options = {}): string | undefined {
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return undefined;
  const path = (binding as Record<string, unknown>).path;
  if (Object.keys(binding).length !== 1 || typeof path !== 'string' || !path.startsWith('/') || path === '/') return undefined;
  const tokens = parsePointerTokens({ pointer: path });
  return tokens.some(token => ['__proto__', 'prototype', 'constructor'].includes(token)) ? undefined : path;
}

/** Local form edits use the same updateDataModel path as streamed edits. No tool call is made. */
export function writeNumericBinding({ interpreter, surfaceId, binding, value }: {
  interpreter: A2uiInterpreter; surfaceId: string; binding: unknown; value: string;
}, { onChange }: { onChange?: (message: UpdateDataModelMessage) => void } = {}): { ok: true } | { ok: false; reason: string } {
  const path = bindingPath({ binding });
  if (path === undefined) return { ok: false, reason: 'Expected a safe absolute numeric field path' };
  const surface = interpreter.getSurface({ surfaceId });
  const current = getAtPointer({ doc: surface?.dataModel, pointer: path });
  if (!current.found || typeof current.value !== 'number') return { ok: false, reason: 'Expected an existing numeric field' };
  const numeric = Number(value);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()) || !Number.isFinite(numeric)) {
    return { ok: false, reason: 'Enter a finite number' };
  }
  const message: UpdateDataModelMessage = { version: 'v1.0', updateDataModel: { surfaceId, path, value: numeric } };
  const result = interpreter.applyAgentMessage({ raw: message });
  if (result.rendererMessages.length) return { ok: false, reason: 'Numeric update refused' };
  onChange?.(message);
  return { ok: true };
}
