import { rules } from './rules.mjs';

const knownIds = new Set(rules.map(([id]) => id));

function isRuleList(list) {
  return Array.isArray(list) && list.length <= 12 && list.every(rule =>
    /^custom-[a-z0-9-]{1,40}$/u.test(rule?.id) && typeof rule.text === 'string'
    && rule.text.length >= 3 && rule.text.length <= 100);
}

function validateRules({ disabledRules = [], literalRules = [] }) {
  if (!Array.isArray(disabledRules) || !disabledRules.every(id => knownIds.has(id)) || !isRuleList(literalRules)) {
    throw new Error('Invalid rule settings.');
  }
  // Duplicate IDs make it impossible to tell which configured rule matched.
  if (new Set(literalRules.map(({ id }) => id)).size !== literalRules.length) throw new Error('Duplicate rule ID.');
  return { disabled: new Set(disabledRules), custom: literalRules, configurationIssue: false };
}

function parseSettings(configuration) {
  const json = /(?:^|\n)```json\r?\n([\s\S]*?)\r?\n```(?:\r?\n|$)/u.exec(configuration)?.[1];
  const data = JSON.parse(json);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected a settings object.');
  // Unknown options can represent a misspelled setting. Retain all built-ins if the file is invalid.
  if (!Object.keys(data).every(key => key === 'disabledRules' || key === 'literalRules')) {
    throw new Error('Unknown rule setting.');
  }
  return validateRules(data);
}

function resolveSettings(configuration) {
  const defaults = { disabled: new Set(), custom: [], configurationIssue: false };
  if (configuration === undefined) return defaults;
  try {
    return parseSettings(configuration);
  } catch {
    return { ...defaults, configurationIssue: true };
  }
}

export default {
  invoke({ input: { content, configuration } }) {
    const { disabled, custom, configurationIssue } = resolveSettings(configuration);
    const findings = rules.filter(([id, , pattern]) => !disabled.has(id) && pattern.test(content))
      .map(([id, description]) => ({ id, description }));
    // Report rule IDs and remediation only. The source may contain a credential.
    for (const { id, text } of custom.filter(rule => content.includes(rule.text))) {
      findings.push({ id, description: 'Review this match against your configured rule.' });
    }
    return { findings, configurationIssue };
  },
};
