import { bounds } from './range.mjs';
import { expandOccurrences } from './recurrence.mjs';
import { normalizeEvent, span } from './schemas.mjs';
import { check } from './validate.mjs';

function publicFields(event) {
  const { id, title, start, end, allDay, timeZone, location, notes } = event;
  check(typeof id === 'string' && id.length && typeof allDay === 'boolean');
  span(event);
  const fields = { title, start, end, allDay };
  if (timeZone !== undefined) fields.timeZone = timeZone;
  if (location !== undefined) fields.location = location;
  if (notes !== undefined) fields.notes = notes;
  return { id, ...normalizeEvent(fields) };
}

export function createCalendarEventSource({ store, onOmitted }) {
  return Object.freeze({
    id: 'workspace-calendar',
    async get({ id, signal }) {
      signal?.throwIfAborted();
      const event = await store.get({ id, signal });
      return event ? publicFields(event) : null;
    },
    async list({ start, end, timeZone, signal }) {
      const range = bounds({ start, end, timeZone });
      signal.throwIfAborted();
      const onSkipped = () => onOmitted?.({ reason: 'INVALID_EVENT' });
      const events = await store.listByRange({ ...range, signal, onSkipped });
      const result = [];
      for (const event of events) {
        signal.throwIfAborted();
        try {
          publicFields(event);
          const rows = expandOccurrences({ event, range, signal }).map(publicFields);
          result.push(...rows);
        } catch {
          signal.throwIfAborted();
          onOmitted?.({ reason: 'INVALID_EVENT' });
        }
      }
      return result;
    },
  });
}

function supportedId(id, sourceContext) {
  if (id === 'workspace-calendar') return true;
  return typeof sourceContext === 'function' && typeof id === 'string' &&
    !['workspace', 'workspace_calendar'].includes(id) && /^[a-z][a-z0-9_]{0,63}$/.test(id);
}

function externalDefinition(defineProviderContribution, definition, sourceContext, input) {
  const { plugin, descriptor: { id } } = input;
  return defineProviderContribution({
    contract: 'calendar.event-source',
    filename: definition.filename,
    parse: definition.parse,
    validate({ exported }) {
      if (typeof exported !== 'function') return 'Invalid calendar provider';
      // Each factory receives only the bindings supplied for its own plugin and source.
      const bindings = sourceContext({ pluginId: plugin.pluginId, id });
      if (bindings == null) return 'Calendar source unavailable';
      const source = exported(bindings);
      if (source?.id !== id || typeof source.list !== 'function') return 'Invalid calendar source';
      return Object.freeze({
        id, list: source.list.bind(source),
        ...(typeof source.get === 'function' && { get: source.get.bind(source) }),
        ...(typeof source.label === 'string' && { label: source.label }),
      });
    },
  });
}

// The host supplies the existing contribution owner so the plugin never imports
// executable files on its own or reaches into another workspace's registry.
export function calendarSourceContribution({ defineProviderContribution, store, onOmitted, sourceContext }) {
  const definition = defineProviderContribution({
    contract: 'calendar.event-source',
    filename: 'jini-calendar-sources.json',
    parse({ raw }) {
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        return { ok: false, reason: 'Invalid calendar sources' };
      }
      const { schemaVersion, sources } = data ?? {};
      const valid =
        schemaVersion === 1 &&
        Array.isArray(sources) &&
        sources.every(
          (item) =>
            supportedId(item?.id, sourceContext) &&
            item.module === 'providers/event-source.mjs' &&
            typeof item.label === 'string'
        );
      // Registry keys allow underscores only. Preserve the portable id on the source.
      const descriptors = valid ? sources.map((item) => item.id === 'workspace-calendar' ? { ...item, id: 'workspace_calendar' } : item) : [];
      return valid ? { ok: true, descriptors } : { ok: false, reason: 'Invalid calendar sources' };
    },
    validate({ exported }) {
      if (typeof exported !== 'function') return { ok: false, reason: 'Invalid calendar provider' };
      try {
        const source = exported({ store, onOmitted });
        return source?.id === 'workspace-calendar' && typeof source.list === 'function'
          ? Object.freeze({ id: source.id, list: source.list.bind(source), get: source.get.bind(source) })
          : { ok: false, reason: 'Invalid calendar source' };
      } catch {
        return { ok: false, reason: 'Calendar provider failed to initialize' };
      }
    },
  });
  // The lifecycle loader uses strings for refusals and treats any object as a provider.
  if (!definition.load) return definition;
  return {
    ...definition,
    async load(input) {
      const { id } = input.descriptor;
      if (id !== 'workspace_calendar') {
        if (!supportedId(id, sourceContext) || id === 'workspace-calendar') return 'Invalid calendar source';
        return externalDefinition(defineProviderContribution, definition, sourceContext, input).load(input);
      }
      const result = await definition.load(input);
      const provider = result.definition?.provider;
      return provider?.ok === false ? provider.reason : result;
    },
  };
}
