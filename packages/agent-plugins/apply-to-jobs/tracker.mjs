const headers = {
  company: ['company', 'employer', 'organization'],
  role: ['role', 'job', 'position', 'title', 'jobtitle'],
  status: ['status', 'currentstatus', 'applicationstatus'],
  url: ['url', 'link', 'posting', 'joburl'],
  'req-id': ['req', 'reqid', 'jobid', 'jobreqid', 'requisitionid'],
  ats: ['ats', 'platform'],
  deadline: ['deadline', 'closingdate'],
  pay: ['pay', 'salary', 'compensation'],
  'location-schedule': ['location', 'schedule', 'locationschedule'],
  'key-terms': ['terms', 'keyterms'],
};
const statusRules = [
  ['skipped', /^(?:skipped|declined|passed on)\b/],
  ['new', /^(?:new|not (?:yet )?applied|to apply)\b/],
  ['waiting-on-you', /\b(?:(?:not|never|likely|probably|possibly|maybe)\s+(?:yet\s+)?submitted|unconfirmed|unverified|not (?:yet )?confirmed|no (?:confirmation|proof)|not (?:yet )?ready to submit)\b|^submitted[\s(]*(?:likely|probably|possibly|maybe)\b/],
  ['ready-to-submit', /\b(?:ready (?:for you )?to submit|ready for submission)\b/],
  ['submitted', /(?:^|[.!]\s+)submitted(?=\s*(?:$|[.!(:—–-]|by\b|on\b|\d|confirmed\b|successfully\b))/],
  ['follow-up', /^(?:interview|follow[- ]up)\b/],
  ['done', /^(?:done|withdrawn|rejected|closed)\b/],
  ['drafting', /^draft(?:ing)?\b/],
  ['screening', /^screen(?:ed|ing)?\b/],
  ['in-progress', /^in progress\b/],
];

function markdownCells(line) {
  return line.trim().replace(/^\|/u, '').replace(/(?<!\\)\|$/u, '').split(/(?<!\\)\|/u)
    .map(value => value.replaceAll('\\|', '|').trim());
}

function cleanMarkdown(text) {
  return text.replace(/\[([^\]]+)\]\((?:[^)]|\\\))+\)/gu, '$1').replace(/<br\s*\/?>/giu, '\n')
    .replace(/\*\*|__|\x60/gu, '').trim();
}

function columnIndices(cells) {
  const normalized = cells.map(text => text.toLowerCase().replace(/[^a-z]/gu, ''));
  const indices = Object.fromEntries(Object.entries(headers)
    .map(([key, aliases]) => [key, normalized.findIndex(value => aliases.includes(value))]));
  return [indices.company, indices.role, indices.status].includes(-1) ? undefined : indices;
}

function markdownHeader(lines, index) {
  const header = lines[index];
  const divider = lines[index + 1];
  if (!header?.includes('|') || !divider?.includes('|')) return undefined;
  const cells = markdownCells(header);
  const separator = markdownCells(divider);
  if (cells.length !== separator.length || !separator.every(cell => /^:?-{3,}:?$/u.test(cell))) return undefined;
  const indices = columnIndices(cells.map(cleanMarkdown));
  return indices && { width: cells.length, indices };
}

function statusOf(value) {
  const normalized = value.toLowerCase().replace(/^[^a-z]+/u, '');
  return normalized ? statusRules.find(([, pattern]) => pattern.test(normalized))?.[0] ?? 'waiting-on-you' : 'new';
}

function convert(row, indices, line, format) {
  const clean = format === 'CSV' ? text => text.trim() : cleanMarkdown;
  const field = index => clean(row[index] ?? '');
  const fields = Object.fromEntries(Object.keys(headers).filter(name => !['status', 'url'].includes(name))
    .map(name => [name, field(indices[name]).slice(0, 4000)]).filter(([, value]) => value));
  if (!fields.company || !fields.role) return undefined;
  const trackerStatus = field(indices.status).slice(0, 15900);
  const status = statusOf(trackerStatus);
  const sourceUrl = [indices.url, indices.role, indices.company].map(index => row[index] ?? '').join(' ')
    .match(/https?:\/\/[^\s)\]<>]+/iu)?.[0] ?? null;
  return {
    line, trackerStatus,
    input: {
      typeId: 'job-application', title: `${fields.role} · ${fields.company}`.slice(0, 120), fields, sourceUrl, status,
      ...(status === 'skipped' ? { reason: trackerStatus } : {}),
      ...(status === 'submitted' ? { evidence: `${format} tracker: ${trackerStatus}` } : {}),
    },
  };
}

function record(result, row, columns, line, format) {
  const entry = row.length === columns.width && convert(row, columns.indices, line, format);
  if (!entry) {
    result.ignored++;
    return;
  }
  result.rows.push(entry);
  if (result.rows.length > 500) throw new Error('Choose a tracker with at most 500 application rows.');
}

function csvTracker([headings = [], ...rows]) {
  const indices = columnIndices(headings);
  const result = { rows: [], ignored: 0 };
  if (indices) rows.forEach((row, index) => record(result, row, { indices, width: headings.length }, index + 2, 'CSV'));
  return result;
}

function consumeTable(lines, start, columns, result) {
  let index = start;
  while (lines[index]?.includes('|') && !markdownHeader(lines, index)) {
    record(result, markdownCells(lines[index]), columns, index + 1, 'Markdown');
    index++;
  }
  return index - 1;
}

function markdownTracker(markdown) {
  const result = { rows: [], ignored: 0 };
  const lines = markdown.split(/\r?\n/u);
  let fence;
  for (let index = 0; index < lines.length; index++) {
    const marker = /^\s*([`~])\1{2,}/u.exec(lines[index])?.[1];
    // Ignore sample tables embedded in fenced source snippets.
    if (marker) {
      fence = fence === marker ? undefined : fence ?? marker;
      continue;
    }
    if (fence) continue;
    const columns = markdownHeader(lines, index);
    if (columns) index = consumeTable(lines, index + 2, columns, result);
  }
  return result;
}

export default {
  invoke({ input }) {
    const result = input.csvRows ? csvTracker(input.csvRows) : markdownTracker(input.markdown);
    if (result.rows.length === 0) throw new Error('Include tracker rows with Company, Role, and Status columns.');
    return result;
  },
};
