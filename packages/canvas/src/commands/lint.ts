import { ToolInputError } from '@jini-ai/core';
import type {
  CanvasInlineDeclaration, CanvasLintFinding, CanvasLintFix, CanvasLintReport, CanvasScreen, CanvasSnapshot, CanvasToken,
} from '../contracts.js';
import type {
  CanvasA11yViolation, CanvasElement, CanvasLintPort, CanvasSignal, DesignCanvasDependencies,
} from '../ports.js';
import { assertPinned } from './export.js';
import { parseInlineStyle } from './inline-style.js';
import { id, invalid, type Input } from './input.js';
import { patchableStyle, screenById } from './screen.js';

export interface LintInvocation {
  readonly dependencies: DesignCanvasDependencies;
  readonly board: CanvasSnapshot;
  readonly input: Input;
  readonly signal: CanvasSignal;
}

// Mirrors the published region-handle grammar: lowercase words joined by single hyphens, at most 128 characters.
const STABLE_HANDLE = /^(?=.{1,128}$)[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const INTERACTIVE_TAGS: ReadonlySet<string> = new Set(['button', 'select', 'textarea', 'summary']);
const INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
  'button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'combobox', 'textbox', 'slider', 'spinbutton',
]);

/** Lint the whole board or one screen. Findings name the revision they belong to. */
export async function lintBoard({ dependencies, board, input, signal }: LintInvocation): Promise<CanvasLintReport> {
  const screenId = input.screenId === undefined ? undefined : id(input, 'screenId');
  const screens = screenId === undefined ? board.screens : [screenById({ board, screenId })];
  const findings: CanvasLintFinding[] = hotspotFindings({ board, screenId });
  for (const screen of screens) {
    signal.throwIfAborted();
    const elements = dependencies.html.elements({ html: screen.html });
    findings.push(...elementFindings({ board, screen, elements }));
    findings.push(...await portFindings({ screen, elements, lint: dependencies.lint, signal }));
  }
  signal.throwIfAborted();
  await assertPinned({ dependencies, board, signal });
  return { revision: board.revision, findings };
}

function elementFindings({ board, screen, elements }: {
  board: CanvasSnapshot; screen: CanvasScreen; elements: readonly CanvasElement[];
}): CanvasLintFinding[] {
  const counts = new Map<string, number>();
  for (const element of elements) counts.set(element.handle, (counts.get(element.handle) ?? 0) + 1);
  const duplicates = [...counts].filter(([, count]) => count > 1).map(([handle, count]) => duplicateFinding({ screen, handle, count }));
  return [...duplicates, ...elements.flatMap(element => inspected({ board, screen, element }))];
}

function inspected({ board, screen, element }: {
  board: CanvasSnapshot; screen: CanvasScreen; element: CanvasElement;
}): CanvasLintFinding[] {
  return [
    ...handleFindings({ screen, element }),
    ...imageFindings({ screen, element }),
    ...interactiveFindings({ screen, element }),
    ...tokenFindings({ board, screen, element }),
  ];
}

function handleFindings({ screen, element }: { screen: CanvasScreen; element: CanvasElement }): CanvasLintFinding[] {
  const base = { rule: 'unstable-handle' as const, severity: 'warning' as const, screenId: screen.id, handle: element.handle };
  if (element.start < 0 || element.openEnd <= element.start) {
    return [{ ...base, message: `Handle "${element.handle}" has no safe source range, so patchElement cannot edit it. Rename it in a host editor. Details: canvas.lint.unsafe-handle` }];
  }
  if (!STABLE_HANDLE.test(element.handle)) {
    return [{ ...base, message: `Handle "${element.handle}" is not stable. Use lowercase words joined by single hyphens, at most 128 characters. Details: canvas.lint.unstable-handle` }];
  }
  return [];
}

function duplicateFinding({ screen, handle, count }: { screen: CanvasScreen; handle: string; count: number }): CanvasLintFinding {
  return {
    rule: 'duplicate-handle', severity: 'error', screenId: screen.id, handle,
    message: `Handle "${handle}" appears ${count} times on screen "${screen.id}". patchElement cannot tell the elements apart; give each one a unique handle. Details: canvas.lint.duplicate-handle`,
    details: { count },
  };
}

function imageFindings({ screen, element }: { screen: CanvasScreen; element: CanvasElement }): CanvasLintFinding[] {
  const type = element.attributes?.type?.toLowerCase();
  const image = element.tag === 'img' || (element.tag === 'input' && type === 'image');
  if (!image || element.attributes?.alt !== undefined) return [];
  return [{
    rule: 'image-alt', severity: 'error', screenId: screen.id, handle: element.handle,
    message: `Image "${element.handle}" has no alt attribute. Add alt text, or alt="" when the image is decorative. Details: canvas.lint.image-alt`,
  }];
}

function interactiveFindings({ screen, element }: { screen: CanvasScreen; element: CanvasElement }): CanvasLintFinding[] {
  if (!interactive(element) || accessibleName({ html: screen.html, element })) return [];
  return [{
    rule: 'interactive-name', severity: 'error', screenId: screen.id, handle: element.handle,
    message: `Interactive <${element.tag ?? 'element'}> "${element.handle}" has no accessible text. Add visible text, aria-label or aria-labelledby. Details: canvas.lint.interactive-name`,
  }];
}

function interactive(element: CanvasElement): boolean {
  const attributes = element.attributes ?? {};
  if (attributes['aria-hidden'] === 'true' || attributes.hidden !== undefined) return false;
  if (element.tag === 'a') return attributes.href !== undefined;
  if (element.tag === 'input') return (attributes.type ?? 'text').toLowerCase() !== 'hidden';
  if (element.tag !== undefined && INTERACTIVE_TAGS.has(element.tag)) return true;
  return attributes.role !== undefined && INTERACTIVE_ROLES.has(attributes.role.toLowerCase());
}

function accessibleName({ html, element }: { html: string; element: CanvasElement }): boolean {
  const attributes = element.attributes ?? {};
  if (present(attributes['aria-label']) || present(attributes['aria-labelledby']) || present(attributes.title)) return true;
  if (element.tag === 'input') return present(attributes.value) || present(attributes.alt);
  if (element.tag === 'img') return present(attributes.alt);
  return visibleText(innerSource({ html, element })) !== '';
}

function innerSource({ html, element }: { html: string; element: CanvasElement }): string {
  if (element.text) return html.slice(element.text.start, element.text.end);
  if (element.openEnd < 0 || element.innerEnd === undefined || element.innerEnd < element.openEnd) return '';
  return html.slice(element.openEnd, element.innerEnd);
}

const MARKUP = /<!--[\s\S]*?-->|<[^>]*>/gu;
const EMBEDDED_LABEL = /\b(?:alt|aria-label)\s*=\s*(?:"([^"]*)"|'([^']*)')/giu;

function visibleText(source: string): string {
  const labels = [...source.matchAll(EMBEDDED_LABEL)].map(match => match[1] ?? match[2] ?? '').join(' ');
  const text = decodeEntities(source.replace(MARKUP, ' ')).replace(/\s+/gu, ' ').trim();
  return `${text} ${labels}`.trim();
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Decode the common named and numeric entities a screen author writes in visible text. */
function decodeEntities(source: string): string {
  return source.replace(/&(#x?[0-9a-f]+|[a-z]+);/giu, (whole: string, name: string) => {
    if (name.startsWith('#')) {
      const code = name[1]?.toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function present(value: string | undefined): boolean {
  return value !== undefined && value.trim() !== '';
}

function tokenFindings({ board, screen, element }: {
  board: CanvasSnapshot; screen: CanvasScreen; element: CanvasElement;
}): CanvasLintFinding[] {
  const source = element.style?.value;
  if (source === undefined) return [];
  const tokens = board.tokens.map(token => ({ token, value: normalize(token.value) }));
  return parseInlineStyle(source).flatMap(declaration => {
    if (declaration.value.includes('var(')) return [];
    const match = tokens.find(row => row.value === normalize(declaration.value));
    return match ? [driftFinding({ screen, element, declaration, token: match.token })] : [];
  });
}

function normalize(value: string): string {
  return value.trim().replace(/\s+/gu, ' ').toLowerCase();
}

function driftFinding({ screen, element, declaration, token }: {
  screen: CanvasScreen; element: CanvasElement; declaration: CanvasInlineDeclaration; token: CanvasToken;
}): CanvasLintFinding {
  const reference = `var(${token.name})`;
  const fix: CanvasLintFix | undefined = patchableStyle({ property: declaration.property, value: reference })
    ? { style: { [declaration.property]: reference } } : undefined;
  return {
    rule: 'token-drift', severity: 'warning', screenId: screen.id, handle: element.handle,
    message: `Inline ${declaration.property} is "${declaration.value}", which equals board token ${token.name}. Use var(${token.name}) so a token change reaches this screen. Details: canvas.lint.token-drift`,
    details: { property: declaration.property, value: declaration.value, token: token.name },
    ...(fix ? { fix } : {}),
  };
}

function hotspotFindings({ board, screenId }: { board: CanvasSnapshot; screenId?: string | undefined }): CanvasLintFinding[] {
  const screens: ReadonlySet<string> = new Set(board.screens.map(screen => screen.id));
  return board.hotspots.filter(hotspot => screenId === undefined || hotspot.screenId === screenId).flatMap(hotspot => {
    const findings: CanvasLintFinding[] = [];
    if (!screens.has(hotspot.screenId)) findings.push(danglingFinding({ hotspot, role: 'source screen', missing: hotspot.screenId }));
    if (hotspot.action !== 'back' && (hotspot.targetId === undefined || !screens.has(hotspot.targetId))) {
      findings.push(danglingFinding({ hotspot, role: 'target screen', missing: hotspot.targetId ?? '(none)' }));
    }
    return findings;
  });
}

function danglingFinding({ hotspot, role, missing }: {
  hotspot: CanvasSnapshot['hotspots'][number]; role: string; missing: string;
}): CanvasLintFinding {
  return {
    rule: 'dangling-hotspot', severity: 'error', screenId: hotspot.screenId, hotspotId: hotspot.id,
    message: `Hotspot "${hotspot.id}" points at ${role} "${missing}", which is no longer on the board. Relink it or remove it with design.flow.unlink. Details: canvas.lint.dangling-hotspot`,
    details: { role, missing },
  };
}

async function portFindings({ screen, elements, lint, signal }: {
  screen: CanvasScreen; elements: readonly CanvasElement[]; lint?: CanvasLintPort | undefined; signal: CanvasSignal;
}): Promise<CanvasLintFinding[]> {
  if (!lint) return [];
  const findings: CanvasLintFinding[] = [];
  const byHandle = new Map<string, CanvasElement>();
  const counts = new Map<string, number>();
  for (const element of elements) {
    counts.set(element.handle, (counts.get(element.handle) ?? 0) + 1);
    byHandle.set(element.handle, element);
  }
  for (const [handle, element] of byHandle) {
    if (counts.get(handle) !== 1) continue;
    signal.throwIfAborted();
    if (lint.contrast && visibleText(innerSource({ html: screen.html, element })) !== '') {
      findings.push(...await contrastFindings({ screen, handle, contrast: lint.contrast, signal }));
    }
  }
  if (lint.audit) findings.push(...auditFindings({ screen, violations: await readAudit({ screen, audit: lint.audit, signal }) }));
  return findings;
}

async function measured<T>({ work, where, signal }: {
  work: () => T | Promise<T>; where: string; signal: CanvasSignal;
}): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (signal.aborted) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new ToolInputError({ message: `The design lint port failed at ${where}. ${reason} Details: canvas.lint.port` }, { cause: error });
  }
}

async function contrastFindings({ screen, handle, contrast, signal }: {
  screen: CanvasScreen; handle: string; contrast: NonNullable<CanvasLintPort['contrast']>; signal: CanvasSignal;
}): Promise<CanvasLintFinding[]> {
  const result = await measured({ where: `screen "${screen.id}", handle "${handle}"`, signal, work: () => contrast({ screenId: screen.id, handle }, { signal }) });
  if (result === undefined) return [];
  if (!Number.isFinite(result.ratio) || result.ratio < 0 || result.ratio > 21) {
    invalid(`The design lint port returned contrast "${String(result.ratio)}" for "${handle}", which is not a ratio between 0 and 21. Details: canvas.lint.contrast-result`);
  }
  const required = result.largeText ? 3 : 4.5;
  if (result.ratio >= required) return [];
  const ratio = Math.round(result.ratio * 100) / 100;
  return [{
    rule: 'contrast', severity: 'error', screenId: screen.id, handle,
    message: `Text in "${handle}" has ${ratio}:1 contrast, below the WCAG AA minimum of ${required}:1. Darken the text or lighten its background. Details: canvas.lint.contrast`,
    details: { ratio, required },
  }];
}

async function readAudit({ screen, audit, signal }: {
  screen: CanvasScreen; audit: NonNullable<CanvasLintPort['audit']>; signal: CanvasSignal;
}): Promise<readonly CanvasA11yViolation[]> {
  const violations = await measured({ where: `screen "${screen.id}"`, signal, work: () => audit({ screenId: screen.id }, { signal }) });
  if (!Array.isArray(violations)) invalid(`The design lint audit port did not return a findings list for screen "${screen.id}". Details: canvas.lint.audit-result`);
  return violations;
}

function auditFindings({ screen, violations }: {
  screen: CanvasScreen; violations: readonly CanvasA11yViolation[];
}): CanvasLintFinding[] {
  return violations.map(violation => ({
    rule: 'a11y',
    severity: violation.impact === 'critical' || violation.impact === 'serious' ? 'error' : 'warning',
    screenId: screen.id,
    ...(violation.handle === undefined ? {} : { handle: violation.handle }),
    message: `${violation.message || violation.id} (${violation.id}). Details: canvas.lint.a11y`,
    details: { rule: violation.id, impact: violation.impact ?? 'unknown' },
  }));
}
