import { createConsoleLogger } from '@jini-ai/core/primitives';
import { settleTracker } from '@jini-ai/core/errors/idioms';
import { Validator, type Schema } from '@cfworker/json-schema';
import type { ToolDescriptor } from '@jini-ai/core';
import type { ToolExecutionResult, ToolOutputValidation } from './tool-executor-types.js';

const code = 'TOOL_OUTPUT_SCHEMA_MISMATCH';

// Only expose names from the declared schema. Instance pointers can contain arbitrary output keys.
function fieldName(schema: Schema, value: unknown): string | undefined {
  const result = new Validator(schema, '2020-12', false).validate(value);
  if (result.valid) return undefined;
  const issue = result.errors.at(-1);
  if (!issue) return '$';
  const path = [...issue.keywordLocation.matchAll(/\/properties\/([^/]+)/gu)].map(match => match[1]);
  if (issue.keyword === 'required') {
    const missing = /required property "([^"]+)"[.]$/u.exec(issue.error)?.[1];
    if (missing) path.push(missing);
  }
  return path.length ? path.join('.') : '$';
}

function check(schema: unknown, value: unknown) {
  try { return fieldName(schema as Schema, value); }
  catch (error) {
    createConsoleLogger({ prefix: '' }).warn({ message: 'Could not check tool output schema' }, { error });
    return '$';
  }
}

export function schemaFailure(input: {
  descriptor: ToolDescriptor; rawOutput: unknown; executionId: string; committed: boolean;
}, validation: Extract<ToolOutputValidation, { mode: 'json-schema' }>): ToolExecutionResult | undefined {
  const { descriptor, rawOutput, executionId, committed } = input;
  if (descriptor.outputSchema === undefined) return undefined;
  const field = check(descriptor.outputSchema, rawOutput);
  if (field === undefined) return undefined;
  // Observability must not change the outcome of a settled operation.
  settleTracker({ end: () => validation.reportMismatch({ toolId: descriptor.id, code, field }) });
  const caution = descriptor.readOnly ? '' : ' The handler ran. Check its effects before repeating it.';
  const warning = committed ? ' The write was saved. Do not repeat it.' : caution;
  return { executionId, status: 'failed', errorKind: 'internal', errorCode: code,
    error: `Tool output does not match the declared schema at ${field}.${warning}` };
}
