import type { AgentQuestionPort, AskChoiceQuestion } from '@jini-ai/core/contracts/agents';
import { abortable } from '@jini-ai/core/provider-entry';

/** A question as the engines' question tools phrase it. */
export interface AgentQuestion {
  question: string;
  header: string;
  options: readonly { label: string; description?: string }[];
  multiple?: boolean;
}

export const questionParameters = {
  type: 'object', required: ['questions'],
  properties: { questions: { type: 'array', items: {
    type: 'object', required: ['question', 'header', 'options'],
    properties: {
      question: { type: 'string' },
      header: { type: 'string', description: 'A very short label' },
      multiple: { type: 'boolean', description: 'Allow more than one choice' },
      options: { type: 'array', items: { type: 'object', required: ['label'],
        properties: { label: { type: 'string' }, description: { type: 'string' } } } },
    },
  } } },
};

const unanswered = 'The user did not answer. Continue with your best judgement and say what you assumed.';

function choiceQuestion({ question, header, options, multiple }: AgentQuestion): AskChoiceQuestion {
  const select = {
    label: header,
    options: options.map(({ label, description }) => ({ value: label, label, ...(description ? { description } : {}) })),
  };
  return { title: question, ...(multiple ? { multiSelect: select } : { singleSelect: select }) };
}

/** The answers for the engine, one list per question. Without an answer each list says why. */
export async function answerQuestions(
  port: AgentQuestionPort | undefined, questions: readonly AgentQuestion[], context: { turnId: string; signal: AbortSignal },
  stop?: AbortController,
): Promise<string[][]> {
  const say = (text: string) => questions.map(() => [text]);
  if (!port) {
    const error = new Error('Nobody can answer questions in this run. Connect a question handler to continue.');
    // Pi treats a thrown tool error as a tool result and otherwise asks the model again.
    stop?.abort(error);
    throw error;
  }
  const answer = await abortable(context.signal, () => port.ask(questions.map(choiceQuestion), context));
  if (!answer.answered) return say(answer.reason ?? unanswered);
  return questions.map((_, index) => [...answer.answers[index] ?? []]);
}
