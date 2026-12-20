import { refusal } from './tool.mjs';

function result(response) {
  if (!response.ok) throw refusal(response.reason, response.message.replace(`${response.reason}: `, ''));
  return response;
}

/**
 * Bind a workspace-scoped RoutineCommands instance. Agent callers must supply
 * the host's exact-draft approval callback in agentApprove.
 */
export function createSchedulerPort({ commands, service, actor, agentApprove, listOccurrences }) {
  const actorFor = id => ({ actor, id });
  const options = expectedRevision => ({ expectedRevision, ...(agentApprove ? { agent: { approve: agentApprove } } : {}) });
  async function list({ offset = 0, limit } = {}) {
    const { routines } = result(await commands.list({ actor }));
    return { schedules: routines.slice(offset, limit === undefined ? undefined : offset + limit), total: routines.length };
  }
  async function routineHistory(id, before) {
    const runs = [];
    let cursor;
    do {
      const page = result(await commands.listRuns(actorFor(id), { cursor, limit: 100 }));
      runs.push(...page.runs.filter(run => before === undefined || run.sequence < before));
      cursor = page.nextCursor;
    } while (cursor && runs.length < 31);
    return runs;
  }
  async function history({ id, before }) {
    const ids = id ? [id] : (await list()).schedules.map(row => row.id);
    const pages = await Promise.all(ids.map(routineId => routineHistory(routineId, before)));
    return pages.flat().sort((a, b) => (b.sequence ?? 0) - (a.sequence ?? 0)).slice(0, 31);
  }
  async function cancel({ id, runId, expectedRevision }) {
    if (!runId) return result(await commands.delete(actorFor(id), options(expectedRevision)));
    result(await commands.get(actorFor(id)));
    if (!service.cancelRun({ routineId: id, runId })) throw refusal('ROUTINE_RUN_NOT_ACTIVE', `run "${runId}" is not active for schedule "${id}"`);
    return { ok: true };
  }
  return {
    handlers: () => service.listHandlers(),
    async occurrences({ start, end, signal }) {
      const { schedules } = await list();
      signal?.throwIfAborted();
      return listOccurrences(schedules, { from: Date.parse(start), to: Date.parse(end) });
    },
    list,
    async get({ id }) { return result(await commands.get(actorFor(id))).routine; },
    async listAnchored({ source, id }) {
      return (await list()).schedules.filter(row => row.anchor?.source === source && row.anchor.id === id);
    },
    async moveAnchored(id, schedule, { expectedRevision }) {
      return result(await commands.update({ ...actorFor(id), patch: { schedule } }, { expectedRevision })).routine;
    },
    async cancelAnchored(id, { note, expectedRevision }) {
      return result(await commands.cancelAnchor({ ...actorFor(id), note }, { expectedRevision })).routine;
    },
    history,
    async create(draft) {
      return result(await commands.create({ actor, draft }, options())).routine;
    },
    async update({ id, patch, expectedRevision }) {
      return result(await commands.update({ ...actorFor(id), patch }, options(expectedRevision))).routine;
    },
    async pause({ id, expectedRevision }) {
      return result(await commands.setEnabled({ ...actorFor(id), enabled: false }, options(expectedRevision))).routine;
    },
    async resume({ id, expectedRevision }) {
      return result(await commands.setEnabled({ ...actorFor(id), enabled: true }, options(expectedRevision))).routine;
    },
    cancel,
  };
}
