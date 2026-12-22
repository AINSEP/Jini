/** Turns a `get_window_state` result into the neutral snapshot shape. */
import type { ComputerElement, ComputerSnapshot } from '../contracts.js';

type Row = Record<string, unknown> & { role: string };

export const short = (value: unknown, max = 220) => (typeof value === 'string' ? value.slice(0, max) : '');

const hasRole = (row: unknown): row is Row => Boolean(row) && typeof (row as Row).role === 'string';

function textEntry(row: Row, mac: boolean) {
  return mac ? /^AXText(?:Field|Area)$/.test(row.role) : row.role === 'Edit' && row.is_password === false;
}

function element(row: Row, parent: unknown, mac: boolean): ComputerElement {
  const protectedField = row.is_password === true || /secure|password/i.test(short(row.subrole) + ' ' + row.role);
  return {
    id: short(row.element_token, 128),
    ...(parent === undefined ? {} : { parent: parent as string }),
    depth: Number.isSafeInteger(row.depth) ? row.depth as number : 0,
    role: short(row.role), label: short(row.title || row.label),
    description: [row.description, row.placeholder, row.subrole].map((value) => short(value, 110)).filter(Boolean).join(' '),
    ...(protectedField ? {} : { value: short(row.value, 400) }),
    protected: protectedField,
    enabled: row.enabled === true, web: row.in_web_content === true || /^AXWebArea$/i.test(row.role),
    textEntry: !protectedField && textEntry(row, mac),
  };
}

/** Incomplete whenever the driver cut the walk short: input is refused on a tree that may hide a protected field. */
function complete(data: Record<string, unknown>, rows: unknown[], mac: boolean) {
  const walked = data.truncated === false && data.nodes_pending === 0 && data.observations_truncated !== true;
  return Boolean(data.snapshot_id) && rows.length > 0 && !data.degraded_reason && (mac ? walked : data.elements_complete === true && walked);
}

export function parseCuaSnapshot(data: Record<string, unknown>, mac: boolean): ComputerSnapshot {
  const rows = Array.isArray(data.elements) ? data.elements as (Row | null)[] : [];
  const handles = new Map(rows.map((row) => [row?.element_index, row?.element_token]));
  const observations = Array.isArray(data.observations) ? data.observations as (Row | null)[] : [];
  const elements = [...rows, ...observations].flatMap((row) =>
    (hasRole(row) ? [element(row, handles.get(row.parent_index), mac)] : []));
  return { title: short(data.window_title), elements, complete: complete(data, rows, mac) };
}
