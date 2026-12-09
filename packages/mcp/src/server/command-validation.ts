import { Validator, type Schema } from '@cfworker/json-schema';
import { createCommandValidation } from '@jini-ai/core/tool-command-validation';

export const { inspectCommand, compileToolSchema } = createCommandValidation(schema => new Validator(schema as Schema, '2020-12', false));
