import { schedulerTranslator } from './copy.mjs';

const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = value => String(value).replace(/[&<>"']/g, character => escapes[character]);

const markup = (h) => `  <header><h2>${h('Scheduler')}</h2><button type="button" data-new>${h('New schedule')}</button></header>
  <p role="status" data-status></p>
  <ul data-list aria-label="${h('Schedules')}"></ul>
  <form data-editor hidden>
    <h3 data-editor-title></h3>
    <label>${h('Name')} <input name="name" required></label>
    <label>${h('Job')} <select name="job" required></select></label>
    <details data-flow hidden>
      <summary>${h('Build an ordered flow')}</summary>
      <label>${h('Steps, one per line')} <textarea data-steps></textarea></label>
      <button type="button" data-apply-flow>${h('Use these steps as job input')}</button>
    </details>
    <label>${h('Job input')} <textarea name="input" required></textarea></label>
    <label>${h('Repeat')} <select name="kind">
      <option value="once">${h('Once')}</option><option value="hourly">${h('Hourly')}</option>
      <option value="daily">${h('Daily')}</option><option value="weekdays">${h('Weekdays')}</option>
      <option value="weekly">${h('Weekly')}</option><option value="cron">${h('Cron')}</option>
    </select></label>
    <label data-field="timezone">${h('Time zone')} <input name="timezone" required></label>
    <label data-field="at">${h('Date and time')} <input type="datetime-local" name="at" step="0.001" required></label>
    <label data-field="minute">${h('Minute of the hour')} <input type="number" min="0" max="59" name="minute" required></label>
    <label data-field="time">${h('Time')} <input type="time" name="time" required></label>
    <label data-field="weekday">${h('Day')} <select name="weekday">
      <option value="0">${h('Sunday')}</option><option value="1">${h('Monday')}</option><option value="2">${h('Tuesday')}</option>
      <option value="3">${h('Wednesday')}</option><option value="4">${h('Thursday')}</option>
      <option value="5">${h('Friday')}</option><option value="6">${h('Saturday')}</option>
    </select></label>
    <label data-field="expression">${h('Cron expression')} <input name="expression" required></label>
    <output data-preview aria-live="polite"></output>
    <label>${h('Missed runs')} <select name="missedRun"><option value="catch-up-one">${h('Run once on return')}</option><option value="skip">${h('Skip')}</option></select></label>
    <details data-limits>
      <summary>${h('Run limits and spending')}</summary>
      <label>${h('Model cost per run (USD)')} <input name="cost" type="number" min="0.000001" step="0.000001" placeholder="${h('Use job default')}"></label>
      <label><span><input name="autoPay" type="checkbox"> ${h('Allow auto-pay')}</span></label>
      <label>${h('Spending cap')} <input name="spendCap" type="number" min="0" step="0.000001"></label>
      <label>${h('Spending currency')} <input name="currency" placeholder="USD"></label>
      <label>${h('Cap period')} <select name="period">
        <option value="run">${h('Per run')}</option><option value="day">${h('Per day')}</option>
        <option value="week">${h('Per week')}</option><option value="month">${h('Per month')}</option>
      </select></label>
    </details>
    <div><button type="submit">${h('Save')}</button><button type="button" data-close-editor>${h('Close')}</button></div>
  </form>
  <aside data-history hidden aria-label="${h('Run history')}">
    <header><h3>${h('Run history')}</h3><button type="button" data-close-history>${h('Close')}</button></header>
    <ol data-runs></ol>
  </aside>
`;

const fields = {
  once: ['at', 'timezone'], hourly: ['minute'], daily: ['time', 'timezone'],
  weekdays: ['time', 'timezone'], weekly: ['time', 'weekday', 'timezone'], cron: ['expression', 'timezone'],
};

function format(at, timeZone, { t, locale }) {
  return at == null ? t('No upcoming run') : new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium', timeStyle: 'short', timeZone,
  }).format(at);
}

function syncFields(form) {
  for (const label of form.querySelectorAll('[data-field]')) {
    label.hidden = !fields[form.elements.kind.value].includes(label.dataset.field);
    label.firstElementChild.disabled = label.hidden;
  }
}

function scheduleFrom(form, rules, previous) {
  const values = Object.fromEntries(new FormData(form));
  const { kind, timezone, at } = values;
  const draft = { ...values, minute: Number(values.minute), weekday: Number(values.weekday), cronExpression: values.expression };
  if (kind === 'once') {
    const [date, time] = at.split('T');
    draft.onceWall = { date, time };
    draft.onceAt = rules.onceInstantFromWall(draft.onceWall, timezone);
  }
  // Editing a name must keep an existing once instant, including a completed occurrence.
  if (previous?.kind === 'once' && kind === 'once' && previous.timezone === timezone) {
    const original = rules.onceWallFromState({ onceAt: previous.at, timezone });
    if (original.date + 'T' + original.time === at) return previous;
  }
  return rules.checkedScheduleValue(draft, new Date());
}

function loadTimingFields(form, schedule, zone, rules) {
  form.elements.kind.value = schedule.kind;
  form.elements.timezone.value = zone;
  for (const key of ['minute', 'time', 'weekday', 'expression']) {
    if (schedule[key] !== undefined) form.elements[key].value = schedule[key];
  }
  if (schedule.kind === 'once' && schedule.at != null) {
    const { date, time } = rules.onceWallFromState({ onceAt: schedule.at, timezone: zone });
    form.elements.at.value = `${date}T${time}`;
  }
}

function loadJobFields(form, job) {
  form.elements.job.value = job?.kind ?? 'reminder';
  form.elements.input.value = JSON.stringify(job?.input ?? { text: '' }, null, 2);
}

function preserveLegacyJob(form, row, t) {
  // Legacy prompt rows have no job descriptor. A metadata edit must preserve that representation.
  form.elements.job.querySelector('[data-legacy]')?.remove();
  if (!row || row.job) return;
  const option = textElement(form.ownerDocument, 'option', t('Existing agent prompt'));
  option.value = 'agent-prompt';
  option.dataset.legacy = '';
  form.elements.job.prepend(option);
  form.elements.job.value = option.value;
}

function microsToUnits(micros) {
  return micros == null ? '' : micros / 1_000_000;
}

function loadLimits(form, row) {
  if (!form.querySelector('[data-limits]')) return;
  const { limits, spend } = row;
  form.elements.cost.value = microsToUnits(limits?.costMicros);
  form.elements.autoPay.checked = spend?.autoPay === true;
  form.elements.spendCap.value = microsToUnits(spend?.capMicros);
  form.elements.currency.value = spend?.currency ?? '';
  form.elements.period.value = spend?.per ?? 'run';
}

function editorLimits(values, previous) {
  const limits = { ...previous };
  const cost = values.get('cost');
  if (cost === '') delete limits.costMicros;
  else limits.costMicros = Math.round(Number(cost) * 1_000_000);
  return Object.keys(limits).length ? limits : null;
}

function editorSpend(values, previous) {
  if (!values.has('autoPay')) return previous?.autoPay ? { ...previous, autoPay: false } : previous ?? null;
  const cap = values.get('spendCap');
  const currency = values.get('currency').trim().toUpperCase();
  return { autoPay: true, ...(cap === '' ? {} : { capMicros: Math.round(Number(cap) * 1_000_000) }),
    ...(currency ? { currency } : {}), per: values.get('period') };
}

function editRunSettings(form, values, previous = {}) {
  // Without the section the page has no say in limits or spending, so the patch must not mention them.
  if (!form.querySelector('[data-limits]')) return {};
  const limits = editorLimits(values, previous.limits);
  const spend = editorSpend(values, previous.spend);
  const changes = {};
  if (JSON.stringify(limits) !== JSON.stringify(previous.limits ?? null)) changes.limits = limits;
  if (JSON.stringify(spend) !== JSON.stringify(previous.spend ?? null)) changes.spend = spend;
  return changes;
}

function initialize(form, row = {}, context, rules) {
  form.reset();
  const { schedule = { kind: 'once' }, name = '', job = {}, missedRun = 'catch-up-one' } = row;
  form.elements.name.value = name;
  loadJobFields(form, job);
  loadLimits(form, row);
  form.elements.missedRun.value = missedRun;
  loadTimingFields(form, schedule, schedule.timezone ?? context.timeZone, rules);
  syncFields(form);
}

function textElement(doc, tag, text) {
  const element = doc.createElement(tag);
  element.textContent = text;
  return element;
}

/** The host supplies the same framework-free rules used by its React picker. */
function flowJobInput(steps, previous) {
  const instructions = steps.split(/\r?\n/).map(step => step.trim()).filter(Boolean);
  // An empty draft should leave the existing input intact.
  if (!instructions.length) throw new Error('Enter at least one step.');
  const numbered = instructions.map((step, index) => `${index + 1}. ${step}`);
  // A newly selected agent job can still contain the reminder editor's default input.
  const settings = typeof previous?.prompt === 'string' ? previous : {};
  return {
    notifyWhen: 'always',
    ...settings,
    prompt: ['Complete these steps in order. If a step fails or requires approval, stop and report where you stopped.', '', ...numbered].join('\n'),
  };
}

function mountFlowBuilder(form, apply, signal) {
  const panel = form.querySelector('[data-flow]');
  const steps = panel.querySelector('[data-steps]');
  const sync = () => { panel.hidden = form.elements.job.value !== 'agent-run'; };
  form.elements.job.addEventListener('change', sync, { signal });
  panel.querySelector('[data-apply-flow]').addEventListener('click', () => apply(() => {
    const input = form.elements.input;
    const previous = input.value.trim() ? JSON.parse(input.value) : null;
    input.value = JSON.stringify(flowJobInput(steps.value, previous), null, 2);
    form.elements.input.focus();
  }), { signal });
  return () => {
    steps.value = '';
    panel.open = false;
    sync();
  };
}

export function mountScheduler({ root, invoke, rules }, { showRunLimits = true, locale, translate } = {}) {
  const language = locale ?? (root.closest('[lang]')?.lang || undefined);
  const t = schedulerTranslator({ locale: language, translate });
  const dates = { t, locale: language };
  root.setAttribute('aria-label', t('Scheduler'));
  root.innerHTML = markup(key => escapeHtml(t(key)));
  if (!showRunLimits) root.querySelector('[data-limits]').remove();
  const doc = root.ownerDocument;
  const abort = new AbortController();
  const find = selector => root.querySelector(selector);
  const form = find('[data-editor]');
  const history = find('[data-history]');
  const status = find('[data-status]');
  const preview = find('[data-preview]');
  let context;
  let editing;

  async function call(name, input) {
    const response = await invoke(`scheduler_${name}`, input);
    if (response.error) throw new Error(response.message ?? response.error);
    return response;
  }
  async function perform(action) {
    try { status.textContent = ''; await action(); }
    catch (error) { status.textContent = t(error.message); }
  }
  function button(label, action) {
    const element = textElement(doc, 'button', t(label));
    element.type = 'button';
    element.addEventListener('click', () => void perform(action), { signal: abort.signal });
    return element;
  }
  const resetFlow = mountFlowBuilder(form, perform, abort.signal);
  function edit(row) {
    editing = row;
    initialize(form, row, context, rules);
    preserveLegacyJob(form, row, t);
    resetFlow();
    find('[data-editor-title]').textContent = t(row ? 'Edit schedule' : 'New schedule');
    form.hidden = false;
    form.elements.name.focus();
  }
  async function showHistory(row) {
    const entries = await call('history', { id: row.id });
    find('[data-runs]').replaceChildren(...entries.map(run => textElement(doc, 'li',
      `${format(run.startedAt, context.timeZone, dates)} · ${t(run.status)} · ${run.error ?? run.summary ?? ''}`)));
    if (!entries.length) find('[data-runs]').append(textElement(doc, 'li', t('No runs yet')));
    history.hidden = false;
  }
  function renderRow(row) {
    const item = doc.createElement('li');
    const { id, revision: expectedRevision } = row;
    const name = textElement(doc, 'strong', row.name);
    name.title = row.name;
    item.append(name,
      textElement(doc, 'span', format(row.nextRunAt, context.timeZone, dates)),
      textElement(doc, 'span', t(row.lastRun?.status ?? 'No runs yet')),
      button(row.enabled ? 'Pause' : 'Resume', async () => {
        await call(row.enabled ? 'pause' : 'resume', { id, expectedRevision });
        await refresh();
      }), button('Edit', () => edit(row)), button('History', () => showHistory(row)));
    return item;
  }
  async function refresh() {
    const { schedules } = await call('list', {});
    find('[data-list]').replaceChildren(...schedules.map(renderRow));
    if (!schedules.length) status.textContent = t('No schedules yet');
  }
  async function save() {
    const values = new FormData(form);
    const schedule = scheduleFrom(form, rules, editing?.schedule);
    const patch = { name: values.get('name'), missedRun: values.get('missedRun'), ...editRunSettings(form, values, editing),
      job: { kind: values.get('job'), input: JSON.parse(values.get('input')) } };
    // Avoid revalidating an unchanged completed once schedule on metadata updates.
    if (schedule !== editing?.schedule) patch.schedule = schedule;
    if (patch.job.kind === 'agent-prompt' || JSON.stringify(patch.job) === JSON.stringify(editing?.job)) delete patch.job;
    if (editing) await call('update', { id: editing.id, expectedRevision: editing.revision, patch });
    else await call('create', patch);
    form.hidden = true;
    await refresh();
  }
  function showPreview() {
    syncFields(form);
    preview.textContent = '';
    if (form.elements.kind.value !== 'cron') return;
    const result = rules.cronPreview({ expression: form.elements.expression.value, timezone: form.elements.timezone.value, now: new Date() });
    preview.textContent = !result.error ? result.runs.map(at => format(at, form.elements.timezone.value, dates)).join(' · ') : t(result.error);
  }

  find('[data-new]').addEventListener('click', () => edit(), { signal: abort.signal });
  find('[data-close-editor]').addEventListener('click', () => { form.hidden = true; }, { signal: abort.signal });
  find('[data-close-history]').addEventListener('click', () => { history.hidden = true; }, { signal: abort.signal });
  form.addEventListener('input', showPreview, { signal: abort.signal });
  form.addEventListener('submit', event => { event.preventDefault(); void perform(save); }, { signal: abort.signal });
  find('[data-new]').disabled = true;
  const ready = perform(async () => {
    context = await call('context', {});
    for (const handler of context.handlers) {
      const option = textElement(doc, 'option', handler.label);
      option.value = handler.kind;
      form.elements.job.append(option);
    }
    await refresh();
    find('[data-new]').disabled = false;
  });
  return { ready, dispose: () => abort.abort() };
}
