import { classifyToolCallApproval, TRASH_BIN_NAMES } from '@jini-ai/core';
import type { ComputerElement, ComputerProviderApp, ComputerSnapshot } from './contracts.js';

// Deletion words can name ordinary windows and text. Action labels and confirmation prompts use approvalTerms.
const protectedTerms = /\b(?:submit|send|pay|purchase|checkout|buy|place (?:an? |your )?order|sign[ -]?in|log[ -]?in|sign[ -]?up|register|password|passcode|passkey|captcha|recaptcha|hcaptcha|verify (?:that )?you(?: are|'re) human|system settings|system preferences|control panel|security settings|administrator|credential|terminal|command prompt|powershell|shell script)\b/iu;
const restrictedApps = /(?:systemsettings|systempreferences|applicationframehost|windows\.immersivecontrolpanel|securityhealth|control\.exe|taskmgr|regedit|keychain|credential|password|terminal|powershell|cmd\.exe|activitymonitor|scripteditor|cua.driver|explorer\.exe|com\.apple\.finder)/iu;
const webApps = /(?:chrome|chromium|safari|firefox|msedge|microsoftedge|brave|opera|vivaldi|waterfox|tor.browser|arc.browser|com\.thebrowser)/iu;
const selectionRole = /^(?:ax(?:row|cell|radiobutton|tab|outlineitem)|listitem|treeitem|tabitem|radiobutton|dataitem)$/iu;
// Buttons, checkboxes and menu items, as macOS, Windows and ARIA/AT-SPI style drivers name them.
const pressRole = /^(?:ax(?:button|menubutton|popupbutton|disclosuretriangle|menuitem|menubaritem)|(?:split|toggle ?|push ?)?button|menu ?item(?:checkbox|radio)?|(?:check|radio) menu item)$/iu;
const toggleRole = /^(?:ax(?:checkbox|switch)|check ?box|switch)$/iu;
/**
 * Protected words that do not make the whole window protected when they only name a button, checkbox or menu
 * item: an ordinary Edit menu or toolbar holds them. Sign-in is clickable; the rest are refused per click.
 */
const controlTerms = /\b(?:submit|send|pay|purchase|checkout|buy|place (?:an? |your )?order|sign[ -]?in|log[ -]?in)\b/giu;
/** Each of these needs an approval card, which this policy cannot request, so the click is refused. */
const approvalTerms: [reason: string, terms: RegExp][] = [
  ['delete', new RegExp(`\\b(?:delete|erase|${TRASH_BIN_NAMES.join('|')}|remove|discard|destroy|wipe|purge|shred|empty|clear|reset|overwrite|replace|uninstall|don[’']?t save)\\b`, 'iu')],
  ['spend money', /\b(?:pay|purchase|buy|checkout|check out|place (?:an? |your )?order|order now|subscribe|donate|upgrade|renew|top up|add funds|transfer|bid|rent)\b/iu],
  ['send or publish', /\b(?:send|submit|publish|post|share|tweet|deploy|go live)\b/iu],
];
/** Buttons that only answer a question, so the window's own text says what they would do. */
const answerName = /^(?:ok|okay|yes|confirm|continue|proceed|accept|agree|apply|done|finish|go ahead|do it)\b/iu;
const scrollingRole = /^(?:ax(?:scrollarea|scrollbar|list|outline|table)|scrollbar|list|tree|table|datagrid)$/iu;

/**
 * `restricted` carries the host's own patterns. A host MUST pass one matching itself: without it, control
 * of the host application could be granted to the AI it hosts.
 */
export const mayGrantComputerApp = ({ identity, name }: ComputerProviderApp, restricted: readonly RegExp[] = []) =>
  !protectedTerms.test(name) && !restrictedApps.test(identity + ' ' + name) &&
  !restricted.some((pattern) => pattern.test(identity + ' ' + name));

/** A `g` or `y` flag makes `test` stateful, so every other grant check would let a restricted app through. */
export function assertRestrictedPatterns(restricted: readonly RegExp[]) {
  if (restricted.some((pattern) => pattern.global || pattern.sticky)) {
    throw new TypeError('A restricted app pattern must not use the g or y flag.');
  }
}

const isControl = ({ role }: ComputerElement) => pressRole.test(role) || toggleRole.test(role);
const words = (...parts: (string | undefined)[]) => parts.join(' ').normalize('NFKC');

function protectedElement(element: ComputerElement) {
  if (element.protected === true) return true;
  const name = words(element.label, element.description);
  return protectedTerms.test(words(element.role) + ' ' + (isControl(element) ? name.replace(controlTerms, ' ') : name));
}

export function requiresComputerHandoff(snapshot: ComputerSnapshot) {
  return protectedTerms.test(snapshot.title.normalize('NFKC')) || snapshot.elements.some(protectedElement);
}

const textField = (element: ComputerElement) => element.textEntry === true;
const acceptedRoles: Record<string, (element: ComputerElement) => boolean> = {
  type: textField, key: textField, double_click: textField,
  click: (element) => textField(element) || selectionRole.test(element.role) || isControl(element),
  scroll: (element) => scrollingRole.test(element.role),
};

const approvalReason = (text: string) => approvalTerms.find(([, terms]) => terms.test(text))?.[0];
const needsCard = (cause: string, reason: string) =>
  `${cause} may ${reason}, which needs an approval card that computer control cannot show. Do this step manually.`;

/** A button, checkbox or menu item that must not be pressed without a card. */
function controlRefusal(snapshot: ComputerSnapshot, element: ComputerElement) {
  const name = words(element.label, element.description).trim();
  // A checkbox only toggles; a nameless button or menu item could do anything, including delete.
  if (!name) return pressRole.test(element.role) ? 'it has no name, so the host cannot tell whether it deletes anything.' : undefined;
  const own = approvalReason(name);
  if (own) return needsCard('it', own);
  if (!pressRole.test(element.role) || !answerName.test(name)) return;
  const asked = approvalReason(words(snapshot.title, ...snapshot.elements
    .filter((node) => !isControl(node) && !node.textEntry)
    .flatMap((node) => [node.label, node.description, node.value])));
  return asked && needsCard('the window asks about an action that', asked);
}

const inBrowser = (snapshot: ComputerSnapshot, app: ComputerProviderApp) =>
  webApps.test(app.identity + ' ' + app.name) || snapshot.elements.some((node) => node.web);

/** Why a click on `element` is refused; nothing when it may be sent. Protected screens are checked before this. */
export function clickRefusal({ snapshot, element, app }: {
  snapshot: ComputerSnapshot; element: ComputerElement; app: ComputerProviderApp;
}) {
  if (!snapshot.complete) return 'the accessibility snapshot is incomplete.';
  if (inBrowser(snapshot, app)) return 'the window is a browser or holds web content.';
  if (element.enabled !== true) return 'it is not enabled.';
  if (!acceptedRoles.click!(element)) return `its role ${element.role} cannot be clicked.`;
  if (isControl(element) && !textField(element)) return controlRefusal(snapshot, element);
}

export function targetElement({ snapshot, id, operation, app }: {
  snapshot: ComputerSnapshot; id: string; operation: string; app: ComputerProviderApp;
}) {
  if (requiresComputerHandoff(snapshot) || !snapshot.complete || inBrowser(snapshot, app)) return;
  const element = snapshot.elements.find((node) => node.id === id);
  if (!element || element.enabled !== true || !acceptedRoles[operation]?.(element)) return;
  if (operation !== 'click' || !clickRefusal({ snapshot, element, app })) return element;
}

/** Check an action and the control it activates. Pass the control's name, never typed content.
 * @complexity O(n) in tool and control name length. */
export function needsActionApproval(
  { toolName, targetName }: { toolName: string; targetName?: string },
  _options: Record<string, never> = {},
): boolean {
  const label = words(targetName);
  const { reason } = classifyToolCallApproval({ toolName, args: {}, browser: { actionHints: [label] } });
  return reason === 'deletion' || reason === 'spending' || reason === 'outbound' || approvalReason(label) !== undefined;
}
