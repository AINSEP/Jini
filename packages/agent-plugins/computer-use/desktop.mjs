import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const short = (value, limit = 220) => typeof value === 'string' ? value.slice(0, limit) : '';
const windowId = value => /^[1-9]\d{0,19}$/u.test(String(value));
const protectedRole = /secure|password/iu;

function application(app, excludedPid) {
  if (!app || app.running !== true || !Number.isSafeInteger(app.pid) || app.pid < 1 || app.pid === excludedPid) return [];
  const identity = [app.bundle_id, app.launch_path].filter(value => typeof value === 'string' && value);
  if (!identity.length || typeof app.name !== 'string') return [];
  const id = createHash('sha256').update(JSON.stringify([app.pid, ...identity])).digest('hex');
  return [{ id, name: short(app.name), pid: app.pid }];
}

function visible(window, pid) {
  return window?.pid === pid && window.is_on_screen === true && window.layer === 0
    && !window.minimized && window.on_current_space !== false
    && window.kind !== 'window_sharing_indicator' && windowId(window.window_id);
}

function element(row) {
  const protectedField = row.is_password === true || protectedRole.test(`${row.subrole ?? ''} ${row.role}`);
  return {
    id: short(row.element_token, 128), role: short(row.role), label: short(row.title || row.label),
    parentIndex: row.parent_index, description: short(row.description, 110),
    value: protectedField ? undefined : short(row.value, 400),
    protected: protectedField, enabled: row.enabled === true,
  };
}

function checkOutcome(result) {
  if (!result || result.isError) throw new Error('The desktop driver refused the operation.');
  const { structuredContent: data = {}, content = [] } = result;
  // A successful MCP envelope can still report an unverified driver action.
  if (['refused', 'unknown'].includes(data.execution_state)
      || ['refused', 'partial', 'unverifiable', 'no_effect'].includes(data.effect)) {
    throw new Error('The desktop driver could not verify the operation.');
  }
  return { data, content };
}

/** Use a host-owned native driver session. The host installs, authenticates, and closes it. */
export function createComputerUseDriver({ callTool, sessionId, excludedPid }) {
  const call = async (name, args, signal) => checkOutcome(await callTool({ name, arguments: { ...args, session: sessionId }, signal }));

  async function applications(signal) {
    const { data } = await call('list_apps', {}, signal);
    if (!Array.isArray(data.apps)) throw new Error('The driver returned an invalid app inventory.');
    return data.apps.flatMap(app => application(app, excludedPid));
  }

  async function windows(app, signal) {
    const record = (await applications(signal)).find(item => item.id === app);
    if (!record) throw new Error('The authorized application is unavailable.');
    const { data } = await call('list_windows', { pid: record.pid, on_screen_only: true }, signal);
    if (!Array.isArray(data.windows)) throw new Error('The driver returned an invalid window inventory.');
    return data.windows.filter(row => visible(row, record.pid));
  }

  async function scope(target, signal) {
    const window = (await windows(target.app, signal)).find(row => String(row.window_id) === target.window);
    if (!window) throw new Error('The authorized window is unavailable.');
    return { pid: window.pid, window_id: window.window_id };
  }

  async function state(target, options, signal) {
    const requested = await scope(target, signal);
    const result = await call('get_window_state', { ...requested, ...options }, signal);
    if (result.data.pid !== requested.pid || String(result.data.window_id) !== String(requested.window_id)) {
      throw new Error('The driver could not verify the authorized window.');
    }
    return result;
  }

  async function snapshot(target, signal) {
    const { data } = await state(target, {
      include_screenshot: false, tree_format: 'elements', max_elements: 300, max_depth: 40, timeout_ms: 1800,
    }, signal);
    const rows = Array.isArray(data.elements) ? data.elements : [];
    const observations = Array.isArray(data.observations) ? data.observations : [];
    const handles = new Map(rows.map(row => [row?.element_index, short(row?.element_token, 128)]));
    const elements = [...rows, ...observations].slice(0, 300).filter(row => typeof row?.role === 'string')
      .map(element).map(({ parentIndex, ...row }) => ({ ...row, parent: handles.get(parentIndex) }));
    const complete = Boolean(data.snapshot_id && rows.length && !data.degraded_reason
      && data.truncated === false && data.nodes_pending === 0 && data.observations_truncated !== true);
    return { title: short(data.window_title), elements, complete };
  }

  async function desktopInput(name, target, payload, signal) {
    // Re-resolve the window after approval. Inputs must only address that window.
    const requested = await scope(target, signal);
    await call(name, { ...requested, delivery_mode: 'background', ...payload }, signal);
    return { status: 'accepted' };
  }

  async function wait(target, { label, timeoutMs }, signal) {
    const until = performance.now() + timeoutMs;
    const search = label.toLowerCase();
    do {
      const current = await snapshot(target, signal);
      if (current.elements.some(row => row.label.toLowerCase().includes(search))) return current;
      await sleep(200, undefined, { signal });
    } while (performance.now() < until);
    throw new Error('Timed out waiting for the accessibility label.');
  }

  return {
    async listApps(signal) {
      return (await applications(signal)).map(({ id, name }) => ({ id, name }));
    },
    async listWindows(app, signal) {
      return (await windows(app, signal)).map(row => ({ id: String(row.window_id), title: short(row.title) }));
    },
    snapshot, wait,
    async screenshot(target, maxDimension, signal) {
      const { content } = await state(target, {
        include_accessibility_tree: false, include_screenshot: true,
        max_dimension: maxDimension, max_image_dimension: maxDimension, display_only: true,
      }, signal);
      const image = content.find(part => part.type === 'image' && ['image/png', 'image/jpeg'].includes(part.mimeType));
      if (!image || typeof image.data !== 'string' || image.data.length > 8_000_000) throw new Error('The window capture is unavailable.');
      return { content: [{ type: 'image', mimeType: image.mimeType, data: image.data }] };
    },
    async readClipboard(signal) {
      const { data } = await call('clipboard_read', { include_text: true }, signal);
      return { text: short(data.text, 4000) };
    },
    async focus(target, signal) {
      await call('bring_to_front', await scope(target, signal), signal);
      return { status: 'accepted' };
    },
    desktopInput,
  };
}
