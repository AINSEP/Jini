import { calendarTool, check, eventTime, keys, timeKind } from '../lib/validate.mjs';

const isId = value => typeof value === 'string' && value.length > 0;

const commands = {
  set_view: {
    fields: ['view'],
    validate: ({ view }) => check(['day', 'week', 'month', 'list'].includes(view)),
  },
  go_to_date: {
    fields: ['date'],
    validate: ({ date }) => check(timeKind(date) === 'date', 'INVALID_TIME'),
  },
  previous: { fields: [] },
  next: { fields: [] },
  today: { fields: [] },
  select_event: {
    fields: ['eventId', 'originalStart'],
    validate({ eventId, originalStart }) {
      check(isId(eventId));
      if (originalStart !== undefined) eventTime(originalStart);
    },
  },
  select_host_item: {
    fields: ['hostId', 'sourceId'],
    validate: ({ hostId, sourceId }) => check(isId(hostId) && (sourceId === undefined || isId(sourceId))),
  },
  set_source_visible: {
    fields: ['sourceId', 'visible'],
    validate: ({ sourceId, visible }) => check(isId(sourceId) && typeof visible === 'boolean'),
  },
};

export default calendarTool(async ({ controlPage, input, signal }) => {
  const action = input?.action;
  check(typeof action === 'string' && Object.hasOwn(commands, action));
  const { fields, validate } = commands[action];
  keys(input, ['action', ...fields]);
  validate?.(input);
  if (!controlPage) return { error: 'CALENDAR_PAGE_UNAVAILABLE' };
  const drawn = await controlPage({ command: input, signal });
  signal?.throwIfAborted();
  return drawn ? { drawn: true } : { error: 'PAGE_COMMAND_NOT_DRAWN' };
}, () => ['Calendar page display in this workspace']);
