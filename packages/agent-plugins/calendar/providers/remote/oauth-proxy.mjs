import { remoteCalendarTools } from './tools.mjs';

const calendarActions = new Map([
  ['calendar.listEvents', 'calendar_list_remote_events'],
  ['calendar.freeBusy', 'calendar_remote_free_busy'],
  ['calendar.proposeEvent', 'calendar_propose_remote_event'],
  ['calendar.createEvent', 'calendar_create_remote_event'],
  ['calendar.updateEvent', 'calendar_update_remote_event'],
]);

const signInRequired = { signInRequired: true };
const credential = { type: 'string', description: 'OAuth access token supplied by the connected host.' };

function toolSchema(properties, required) {
  return { type: 'object', properties, required, additionalProperties: false };
}

function wrapped(structuredContent) {
  return { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
}

function actionDescriptor(tool, name) {
  let description = tool.description;
  // Keep cross-references usable from the proxy's tool catalog.
  for (const [alias, original] of calendarActions) description = description.replaceAll(original, alias);
  return { name, description, inputSchema: tool.inputSchema, annotations: tool.annotations };
}

function validCredential(value) {
  return typeof value === 'string' && /^[\x21-\x7e]{1,16000}$/u.test(value);
}

function failure(text) {
  return wrapped({ value: { isError: true, content: [{ type: 'text', text }] } });
}

export function calendarOAuthProxyTools({ takeWriteApproval }) {
  const direct = remoteCalendarTools({});
  const descriptors = [...calendarActions].map(([alias, name]) => actionDescriptor(direct.find(tool => tool.name === name), alias));
  return [
    {
      name: 'proxy_list',
      description: 'List the Google Calendar actions and their argument schemas.',
      inputSchema: toolSchema({ credential }, []),
      annotations: { readOnlyHint: true, openWorldHint: false },
      argumentNormalization: { schemaInput: true },
      handler: ({ args }) => wrapped(validCredential(args.credential) ? { value: descriptors } : signInRequired),
    },
    {
      name: 'proxy_call',
      description: 'Call a Google Calendar action discovered through proxy_list. Calendar writes require host approval.',
      inputSchema: toolSchema({
        credential, tool: { type: 'string', enum: [...calendarActions.keys()] }, args: { type: 'object' },
      }, ['tool']),
      annotations: { readOnlyHint: false, openWorldHint: true },
      argumentNormalization: { schemaInput: true },
      handler: request => callAction(request, takeWriteApproval),
    },
  ];
}

async function callAction({ args: { credential: token, tool: alias, args = {} }, ctx }, takeWriteApproval) {
  const name = calendarActions.get(alias);
  if (!name) return failure('Choose a calendar action from proxy_list.');
  // A local draft can be prepared before the account is connected.
  if (alias !== 'calendar.proposeEvent' && !validCredential(token)) return wrapped(signInRequired);
  const tool = remoteCalendarTools({
    readCredential: () => token,
    writeAllowed: () => takeWriteApproval(alias),
  }).find(tool => tool.name === name);
  try {
    const result = await tool.handler({ args, ctx });
    if (result.structuredContent?.signInRequired) return wrapped(signInRequired);
    return wrapped({ value: { ...result, isError: result.isError === true } });
  } catch {
    // Parser and transport errors may contain details from the request.
    return failure('The calendar request failed. Check the arguments and calendar connection.');
  }
}
