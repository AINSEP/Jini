import { arg } from '@jini-ai/core';

const optionSchema = {
  type: 'object', additionalProperties: false, required: ['label'],
  properties: {
    label: arg.string({ description: 'The label the user sees for this choice.' }, { minLength: 1 }),
    value: arg.string({ description: 'The value returned when the user selects this option. Defaults to its label.' }, { minLength: 1 }),
    description: arg.string({ description: 'A short explanation of this choice, shown under its label.' }),
  },
} as const;

const selectSchema = {
  type: 'object', additionalProperties: false, required: ['label', 'options'],
  properties: {
    label: arg.string({ description: 'The label shown above this group of choices.' }, { minLength: 1 }),
    options: arg.array({ description: 'The choices shown to the user.', items: { ...optionSchema, required: ['value', 'label'], description: 'One choice.' } }, { minItems: 1 }),
  },
} as const;

/** Model-authored question. Legacy nested selects remain aliases; answers are form-only. */
export const ASK_CHOICE_INPUT_SCHEMA = {
  type: 'object', additionalProperties: false,
  anyOf: [
    { required: ['question', 'options'] },
    { required: ['title', 'singleSelect'] },
    { required: ['title', 'multiSelect'] },
  ],
  properties: {
    question: arg.string({ description: 'The question to ask the user.' }, { minLength: 1 }),
    options: arg.array({ description: 'The choices shown to the user.', items: { ...optionSchema, description: 'One choice.' } }, { minItems: 1 }),
    multiple: arg.boolean({ description: 'Allow several selections. Defaults to false.' }),
    title: arg.string({ description: 'The question to ask when using singleSelect or multiSelect.' }, { minLength: 1 }),
    description: arg.string({ description: 'Optional context displayed below the question.' }),
    submitLabel: arg.string({ description: 'Text on the button that sends the answer.' }),
    singleSelect: { ...selectSchema, description: 'A group of choices that allows one selection. Use this with title.' },
    multiSelect: {
      ...selectSchema, description: 'A group of choices that allows several selections. Use this with title.',
      properties: { ...selectSchema.properties, hint: arg.string({ description: 'Extra instructions shown with the choices.' }) },
    },
  },
} as const;

/** Wire key for the principal-bound fallback answer ticket. */
export const ASK_CHOICE_ANSWER_TICKET_PARAM = '__askChoiceAnswerTicket';

/** Execution-only callback fields. The same handler still verifies the principal-bound ticket. */
export const ASK_CHOICE_INVOCATION_SCHEMA = {
  ...ASK_CHOICE_INPUT_SCHEMA,
  anyOf: [...ASK_CHOICE_INPUT_SCHEMA.anyOf, { required: ['choice', ASK_CHOICE_ANSWER_TICKET_PARAM] }, { required: ['selections', ASK_CHOICE_ANSWER_TICKET_PARAM] }],
  properties: {
    ...ASK_CHOICE_INPUT_SCHEMA.properties,
    choice: { type: 'string' },
    selections: { type: 'array', items: { type: 'string' } },
    [ASK_CHOICE_ANSWER_TICKET_PARAM]: { type: 'string' },
  },
} as const;
