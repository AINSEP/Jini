import type TS from 'typescript';
import { basename } from 'node:path';
import { tokens } from './bm25.js';
import { actualExports } from './imports.js';
import type { Capability, CapabilityMatcher } from './index.js';
import { loadTypeScript } from '../checker-libraries.js';

const ts = loadTypeScript('Jini-first checks');

export interface Finding {
  path: string;
  rule: 'dependency' | 'capability' | 'stdio-jsonrpc' | 'allowlist' | 'baseline' | 'trailer';
  entryPoint?: string;
  importLine?: string;
  message: string;
}

const GUIDANCE = 'If the capability is missing, ask the Jini steward to register a gap and approve it with the jini-gap-approved PR label.';
const SOURCE = /\.[cm]?[jt]sx?$/;
const TEST = /(?:^|\/)(?:tests|__tests__|test|fixtures|__fixtures__)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const EXPORT = /\bexport\s+(?:default\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|class|const|let|var|enum|interface|type)\s+([\w$]+)|\b(?:module\.)?exports\.([\w$]+)/g;
const REEXPORT = /\bexport\s+(?:type\s+)?\{([^}]+)\}/g;
const MODULE = /\b(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s*)['"]([^'"]+)['"]/g;
const MCP = '@jini-ai/mcp';

// Match these specific APIs by whole name. General search keywords also describe ordinary app code.
const REVIEWED_SOURCE_NAMES: ReadonlyMap<string, string> = new Map([
  ['parseCron', '@jini-ai/core/routine-schedule'],
  ['mergePdfs', '@jini-ai/file-processor/write/pdf'],
]);
const NAMED_IMPORT = /\bimport\s+(?:type\s+)?\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g;

function finding(path: string, rule: Finding['rule'], evidence: string, capability: Capability): Finding {
  const { entryPoint, importLine } = capability;
  return { path, rule, entryPoint, importLine, message: `${path}: ${evidence}. Use ${entryPoint}: ${importLine} ${GUIDANCE}` };
}

export function dependencyFinding(path: string, name: string, matcher: CapabilityMatcher): Finding[] {
  const capability = matcher.dependency(name) ?? matcher.strong(name);
  return capability ? [finding(path, 'dependency', `new dependency ${name} overlaps a Jini capability`, capability)] : [];
}

function isStdioServer(path: string, content: string): boolean {
  if (/^rpc\.[cm][jt]s$/.test(basename(path))) return true;
  return /\bstdin\b/.test(content) && /\b(?:stdout|console\.log)\b/.test(content) && /\bjsonrpc\b/i.test(content);
}

function importedModules(content: string): string[] {
  return [...content.matchAll(MODULE)].map(match => match[1]!);
}

function exportedIdentifiers(content: string): string[] {
  const declared = [...content.matchAll(EXPORT)].map(match => match[1] ?? match[2]!);
  const reexported = [...content.matchAll(REEXPORT)].flatMap(match =>
    match[1]!.split(',').map(part => part.trim().split(/\s+as\s+/).at(-1)!));
  return [...declared, ...reexported];
}

export function baselineFindings(path: string, before: string, after: string, matcher: CapabilityMatcher): Finding[] {
  if (isTestFile(path)) return [];
  const previous = new Set(actualExports(path, before));
  return [...new Set(actualExports(path, after))].flatMap(name => {
    // Match the new export alone, so other names in a copied file cannot mask it.
    const capability = previous.has(name) ? undefined : matcher.strong(name);
    return capability ? [finding(path, 'baseline', `new export ${name} in grandfathered source`, capability)] : [];
  });
}

export function isTestFile(path: string): boolean {
  return TEST.test(path);
}

function sourceCapability(path: string, content: string, matcher: CapabilityMatcher): Capability | undefined {
  const modules = importedModules(content);
  const hints = modules.filter(name => !name.startsWith('.') && !name.startsWith('@jini-ai/'));
  return matcher.strong([path.replace(SOURCE, ''), ...exportedIdentifiers(content), ...hints].join(' '));
}

function delegatesTo(capability: Capability, content: string, modules: string[]): boolean {
  // Importing a wrapped package directly is still duplicate work even if the
  // same file also imports a Jini adapter for another part of its workflow.
  if (modules.some(name => capability.wraps.includes(dependencyName(name)))) return false;
  const named = /\{\s*([\w$]+)\s*\}/.exec(capability.importLine)?.[1];
  if (!named) return modules.includes(capability.entryPoint);
  return [...content.matchAll(NAMED_IMPORT)].some(match =>
    match[2] === capability.entryPoint && match[1]!.split(',').some(part =>
      part.trim().replace(/^type\s+/, '').split(/\s+/)[0] === named));
}

function guardedToken(scanner: TS.Scanner, token: TS.SyntaxKind, signal: string): boolean {
  // Identifier signals describe calls; URL signals describe embedded literals.
  if (!signal.includes('://')) return token === ts.SyntaxKind.Identifier && scanner.getTokenText() === signal
    && /^\s*\(/.test(scanner.getText().slice(scanner.getTextPos()));
  return [ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NoSubstitutionTemplateLiteral, ts.SyntaxKind.TemplateHead].includes(token)
    && scanner.getTokenValue().startsWith(signal);
}

export function signalFindings(path: string, content: string, matcher: CapabilityMatcher, previous = ''): Finding[] {
  if (isTestFile(path) || !SOURCE.test(path) || !matcher.signals?.size) return [];
  const before = sourceSignals(path, previous, matcher.signals);
  return [...sourceSignals(path, content, matcher.signals)].flatMap(([signal, count]) =>
    count > (before.get(signal) ?? 0)
      ? [finding(path, 'capability', 'new direct implementation of a guarded operation', matcher.signals!.get(signal)!)] : []);
}

function templateContinuations(path: string, content: string): Set<number> {
  const positions = new Set<number>();
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest);
  function visit(node: TS.Node): void {
    // The parser distinguishes substitution braces from braces in nested code and regexes.
    if (ts.isTemplateSpan(node)) positions.add(node.literal.getStart(source));
    ts.forEachChild(node, visit);
  }
  visit(source);
  return positions;
}

function sourceSignals(path: string, content: string, signals: ReadonlyMap<string, Capability>): Map<string, number> {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, content);
  const counts = new Map<string, number>();
  const continuations = content.includes('${') ? templateContinuations(path, content) : undefined;
  // The scanner skips comments, so an example in a comment cannot trigger a finding.
  while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) {
    // After a substitution, scan the remaining template text as a literal again.
    if (scanner.getToken() === ts.SyntaxKind.CloseBraceToken && continuations?.has(scanner.getTokenStart())) {
      scanner.reScanTemplateToken(false);
    }
    const token = scanner.getToken();
    for (const signal of signals.keys()) {
      if (guardedToken(scanner, token, signal)) counts.set(signal, (counts.get(signal) ?? 0) + 1);
    }
  }
  return counts;
}

function isImplementationSource(path: string): boolean {
  return SOURCE.test(path) && !isTestFile(path) && !/\.d\.[cm]?ts$/.test(path);
}

function existingSourceFindings(path: string, content: string, matcher: CapabilityMatcher): Finding[] {
  const signals = signalFindings(path, content, matcher);
  if (signals.length) return signals;
  const modules = importedModules(content);
  // A thin RPC entry that delegates transport to Jini is the intended use.
  if (isStdioServer(path, content)) {
    const capability = matcher.entry(MCP);
    if (capability && !delegatesTo(capability, content, modules)) return [finding(path, 'stdio-jsonrpc', 'new stdio JSON-RPC server', capability)];
  }
  const capability = sourceCapability(path, content, matcher);
  if (!capability || delegatesTo(capability, content, modules)) return [];
  return [finding(path, 'capability', `new source overlaps ${capability.capability}`, capability)];
}

function reviewedNameFinding(
  path: string, content: string, matcher: CapabilityMatcher, name: string, entry: string, evidence: string,
): Finding[] {
  const capability = matcher.entry(entry);
  // Custom indexes can omit an entry, and a consumer that delegates can keep the API name.
  if (!capability) return [];
  const recommendation = { ...capability, importLine: `import { ${name} } from '${entry}';` };
  // A file may expose the shared implementation under the same name.
  if (delegatesTo(recommendation, content, importedModules(content))) return [];
  return [finding(path, 'capability', evidence, recommendation)];
}

export function reviewedSourceFindings(
  path: string, content: string, matcher: CapabilityMatcher, previous?: string,
): Finding[] {
  if (!isImplementationSource(path)) return [];
  const stem = tokens(basename(path).replace(SOURCE, '')).join(' ');
  const exports = new Set(actualExports(path, content, REVIEWED_SOURCE_NAMES));
  const priorExports = new Set(actualExports(path, previous ?? '', REVIEWED_SOURCE_NAMES));
  return [...REVIEWED_SOURCE_NAMES].flatMap(([name, entry]) => {
    // A filename is evidence only on creation. Compare exports independently of the filename.
    const newFileMatch = previous === undefined && tokens(name).join(' ') === stem;
    const newExport = exports.has(name) && !priorExports.has(name);
    if (!newFileMatch && !newExport) return [];
    // A matching filename can also be a barrel for the shared export.
    if (!newExport && actualExports(path, content).includes(name)) return [];
    const evidence = newExport ? `new export ${name} overlaps a Jini capability` : 'new filename overlaps a Jini capability';
    return reviewedNameFinding(path, content, matcher, name, entry, evidence);
  });
}

export function sourceFinding(path: string, content: string, matcher: CapabilityMatcher): Finding[] {
  if (!isImplementationSource(path)) return [];
  const existing = existingSourceFindings(path, content, matcher);
  const reported = new Set(existing.map(item => item.entryPoint));
  const reviewed = reviewedSourceFindings(path, content, matcher);
  return [...existing, ...reviewed.filter(item => !reported.has(item.entryPoint))];
}

interface DependencyManifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

function dependencyEntries(text: string): [string, string][] {
  const pkg = JSON.parse(text) as DependencyManifest;
  return Object.entries({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies });
}

export function dependencyName(spec: string): string {
  return /^(?:npm:)?(@[^/@\s]+\/[^@\s]+|[^@:/\s]+)(?:@|$)/.exec(spec.includes('@npm:') ? spec.split('@npm:')[1]! : spec)?.[1] ?? '';
}

export function manifestFindings(path: string, before: string, after: string, matcher: CapabilityMatcher): Finding[] {
  const names = (text: string) => dependencyEntries(text).map(([name, spec]) => spec.startsWith('npm:') ? dependencyName(spec) : name);
  const previous = new Set(names(before));
  return [...new Set(names(after))].filter(name => !previous.has(name)).flatMap(name => dependencyFinding(path, name, matcher));
}

/** Each export that matches on its own, so one match cannot hide another. */
function exportFindings(path: string, content: string, matcher: CapabilityMatcher): Finding[] {
  const modules = importedModules(content);
  return [...new Set(actualExports(path, content))].flatMap(name => {
    const capability = matcher.strong(name);
    if (!capability || delegatesTo(capability, content, modules)) return [];
    return [finding(path, 'capability', `export ${name} overlaps ${capability.capability}`, capability)];
  });
}

function wholeFileFindings(path: string, content: string, matcher: CapabilityMatcher, reported: Finding[]): Finding[] {
  const modules = importedModules(content);
  const transport = isStdioServer(path, content) ? matcher.entry(MCP) : undefined;
  const stdio = transport && !delegatesTo(transport, content, modules)
    ? [finding(path, 'stdio-jsonrpc', 'stdio JSON-RPC server', transport)] : [];
  const capability = sourceCapability(path, content, matcher);
  const seen = new Set([...reported, ...stdio].map(item => item.entryPoint));
  if (!capability || seen.has(capability.entryPoint) || delegatesTo(capability, content, modules)) return stdio;
  return [...stdio, finding(path, 'capability', `source overlaps ${capability.capability}`, capability)];
}

/** Every match in a file that is already in the app, unlike `sourceFinding`, which stops at the first kind. */
export function allSourceFindings(path: string, content: string, matcher: CapabilityMatcher): Finding[] {
  if (isTestFile(path) || !SOURCE.test(path) || /\.d\.[cm]?ts$/.test(path)) return [];
  const direct = [...signalFindings(path, content, matcher), ...exportFindings(path, content, matcher)];
  return [...direct, ...wholeFileFindings(path, content, matcher, direct)];
}
