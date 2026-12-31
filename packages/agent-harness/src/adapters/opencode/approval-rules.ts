/**
 * Source for the generated OpenCode plugin's `config` hook. OpenCode reads a session's rules from
 * its agent, plus the rules that session was made with, so the ask rules are stated on every agent
 * and apply to every session. Running in the hook, they are added after all host config is loaded.
 *
 * A rule keeps its pattern and its order: `deny` stays `deny`, and anything else asks.
 */
export const approvalRulesSource = String.raw`
// OpenCode's own agents, with the actions each is already denied. No ask rule is added over those.
const agentDenies = new Map([['build', []], ['general', []], ['plan', ['edit']], ['explore', ['edit']],
  ['compaction', ['bash', 'edit']], ['title', ['bash', 'edit']], ['summary', ['bash', 'edit']]]);
const asRules = value => typeof value === 'string' ? { '*': value } : value ?? {};
const covers = (glob, name) => new RegExp('^' + glob.replace(/[.+^$(){}|[\]\\]/g, '\\$&')
  .replace(/\*/g, '.*').replace(/\?/g, '.') + '$').test(name);

function askRules(action, denied, layers) {
  const rules = denied ? {} : { '*': 'ask' };
  const configured = layers.flatMap(layer => Object.entries(asRules(layer)))
    .filter(([name]) => covers(name, action))
    .flatMap(([, value]) => Object.entries(asRules(value)));
  for (const [pattern, decision] of configured) {
    // The last matching rule wins, so a repeated pattern moves to the end.
    delete rules[pattern];
    rules[pattern] = decision === 'deny' ? 'deny' : 'ask';
  }
  return rules;
}

function askInEverySession(config) {
  config.agent ??= {};
  for (const name of new Set([...agentDenies.keys(), ...Object.keys(config.agent)])) {
    const agent = config.agent[name] ??= {};
    const permission = { ...asRules(agent.permission) };
    for (const action of ['bash', 'edit']) {
      const rules = askRules(action, agentDenies.get(name)?.includes(action), [config.permission, agent.permission]);
      if (Object.keys(rules).length === 0) continue;
      delete permission[action];
      permission[action] = rules;
    }
    agent.permission = permission;
  }
}
`;
