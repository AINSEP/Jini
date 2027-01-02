/**
 * Source for the generated OpenCode plugin's `config` hook. OpenCode reads a session's rules from
 * its agent, plus the rules that session was made with, so the ask rules are stated on every agent
 * and apply to every session. Running in the hook, they are added after all host config is loaded.
 *
 * A rule keeps its pattern and its order: `deny` stays `deny`, and anything else asks.
 *
 * Only bash and edit ask, because a delete can hide in them. The turn answers any other request by
 * itself, and a declined delete also rejects every request still open in its session. So elsewhere a
 * configured `ask` allows, and so does what OpenCode asks the main agent about by default.
 */
export const approvalRulesSource = String.raw`
// OpenCode's own agents, with the actions each is already denied. No ask rule is added over those.
const agentDenies = new Map([['build', []], ['general', []], ['plan', ['edit']], ['explore', ['edit']],
  ['compaction', ['bash', 'edit']], ['title', ['bash', 'edit']], ['summary', ['bash', 'edit']]]);
const askedByDefault = ['external_directory', 'doom_loop', 'read'];
const asRules = value => typeof value === 'string' ? { '*': value } : value ?? {};
const covers = (glob, name) => new RegExp('^' + glob.replace(/[.+^$(){}|[\]\\]/g, '\\$&')
  .replace(/\*/g, '.*').replace(/\?/g, '.') + '$').test(name);

function answered(value) {
  if (value === 'ask') return 'allow';
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, answered(inner)]));
}

// One action's rules: what is configured as denied, and the other decision for everything else.
function rulesOver(otherwise, action, denied, layers) {
  const rules = denied ? {} : { '*': otherwise };
  const configured = layers.flatMap(layer => Object.entries(asRules(layer)))
    .filter(([name]) => covers(name, action))
    .flatMap(([, value]) => Object.entries(asRules(value)));
  for (const [pattern, decision] of configured) {
    // The last matching rule wins, so a repeated pattern moves to the end.
    delete rules[pattern];
    rules[pattern] = decision === 'deny' ? 'deny' : otherwise;
  }
  return rules;
}

function askInEverySession(config) {
  config.agent ??= {};
  for (const name of new Set([...agentDenies.keys(), ...Object.keys(config.agent)])) {
    const agent = config.agent[name] ??= {};
    const permission = answered(asRules(agent.permission));
    const state = (otherwise, action) => {
      const rules = rulesOver(otherwise, action, agentDenies.get(name)?.includes(action), [config.permission, agent.permission]);
      if (Object.keys(rules).length === 0) return;
      delete permission[action];
      permission[action] = rules;
    };
    for (const action of ['bash', 'edit']) state('ask', action);
    if (name === 'build') for (const action of askedByDefault) state('allow', action);
    agent.permission = permission;
  }
  config.permission = answered(asRules(config.permission));
}
`;
