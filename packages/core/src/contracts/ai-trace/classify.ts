/**
 * @module ai-trace/classify
 * Lexical tool-failure classifier. Order matters: "permission denied … timed out" is a denial,
 * and a schema rejection is checked before the generic execution bucket. It reads only the
 * result text the provider surfaced, so a tool that fails with an unhelpful message lands in
 * `execution` — the safe default, since that bucket means "look at the tool".
 */
import type { AiToolErrorClass, AiToolInputFailureStage } from './types.js';

const CLASS_PATTERNS: ReadonlyArray<readonly [AiToolErrorClass, RegExp]> = [
  ['denied', /\b(permission denied|denied|not allowed|not permitted|forbidden|unauthori[sz]ed|requires approval|user rejected|rejected by user)\b/i],
  ['timeout', /\b(timed? ?out|timeout|deadline exceeded|ETIMEDOUT)\b/i],
  // Input validation is spread over several patterns (checked in order) to keep each one readable.
  ['input_validation', /\b(unknown (input|argument|parameter|property|field)|invalid (input|argument|arguments|parameter|params))\b/i],
  ['input_validation', /\b(missing required|is required|required (property|parameter|field)|validation (error|failed)|schema)\b/i],
  ['input_validation', /\b(must be (a|an|of)|expected .+ (got|received)|InputValidationError|unrecognized key)\b/i],
];

export function classifyToolError({ content }: { content: string }): AiToolErrorClass {
  for (const [errorClass, pattern] of CLASS_PATTERNS) {
    if (pattern.test(content)) return errorClass;
  }
  return 'execution';
}

const DELEGATED_GATEWAY = /^(?:mcp__[\w-]+__)?execute_(?:readonly_)?delegated_tool$/u;
const FAILURE_MARKER = /(?:^|\n)(?:\[tool error\] )?\[jini:(invalid_envelope|invalid_command_arguments)\](?=\s|$)/u;

function asFailureStage(value: unknown): AiToolInputFailureStage | undefined {
  return value === 'invalid_envelope' || value === 'invalid_command_arguments' ? value : undefined;
}

/** Canonical events carry the stage directly. CLI echoes can carry the gateway's exact marker. */
export function readToolInputFailureStage({ stage, name, content }: { stage: unknown; name: string; content: string }): AiToolInputFailureStage | undefined {
  return asFailureStage(stage) ?? (DELEGATED_GATEWAY.test(name) ? asFailureStage(FAILURE_MARKER.exec(content)?.[1]) : undefined);
}
