import { TRASH_BIN_NAMES } from './trash-bin-names.js';
import { classifyToolCallApproval } from './tool-call-approval.js';

/** Each of these needs an approval card, which this policy cannot request, so the click is refused. */
const approvalTerms: [reason: 'deletion' | 'spending' | 'outbound', terms: RegExp][] = [
  ['deletion', new RegExp(`\\b(?:delete|erase|${TRASH_BIN_NAMES.join('|')}|remove|discard|destroy|wipe|purge|shred|empty|clear|reset|overwrite|replace|uninstall|don[’']?t save)\\b`, 'iu')],
  ['spending', /\b(?:pay|purchase|buy|checkout|check out|order now|subscribe|donate|upgrade|renew|top up|add funds|transfer|bid|rent)\b/iu],
  ['spending', /\bplace (?:an? |your )?order\b/iu],
  ['outbound', /\b(?:send|submit|publish|post|share|tweet|deploy|go live)\b/iu],
];

type Target = { toolName: string; name?: string; text?: string };
type App = Target & { surface: 'app' };
type Browser = Target & { surface: 'browser'; hints?: readonly string[] } &
  Omit<Parameters<typeof classifyToolCallApproval>[0], 'browser' | 'args'> & { args?: unknown };

function appToolReason(toolName: string) {
  const { reason } = classifyToolCallApproval({ toolName, args: {} });
  return reason === 'deletion' || reason === 'outbound' || reason === 'spending' ? reason : null;
}

function appDecision(toolName: string, label: string) {
  const reason = approvalTerms.find(([, terms]) => terms.test(label))?.[0] ?? appToolReason(toolName);
  const normal = reason ? 'confirm' : 'none';
  const confirmation = reason === 'deletion' ? 'confirm-destructive' : normal;
  return { reason, confirmation } as const;
}

/** Classify an activated control. Pass resolved target names, never the content being typed.
 * App controls use the desktop vocabulary. Browser tools retain the full tool policy and settings. */
export function classifyControlAction(action: App): ReturnType<typeof appDecision>;
export function classifyControlAction(action: Browser): ReturnType<typeof classifyToolCallApproval>;
export function classifyControlAction(action: App | Browser) {
  const labels = [action.name, action.text].filter((value): value is string => !!value);
  if (action.surface === 'app') return appDecision(action.toolName, labels.join(' ').normalize('NFKC'));
  return classifyToolCallApproval({
    ...action, args: action.args ?? {}, browser: { actionHints: [...labels, ...action.hints ?? []] },
  });
}
