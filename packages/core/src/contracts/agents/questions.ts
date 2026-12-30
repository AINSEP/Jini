/** Product-neutral question content; rendering and copy belong to the host. */
export interface AskChoiceSelect {
  readonly label: string;
  readonly hint?: string;
  /** Host-supplied checked defaults; answers are still validated against offered options. */
  readonly value?: readonly string[];
  readonly options: ReadonlyArray<{ value: string; label: string; description?: string }>;
}

export interface AskChoiceQuestion {
  readonly title: string;
  readonly description?: string;
  readonly submitLabel?: string;
  readonly singleSelect?: AskChoiceSelect;
  readonly multiSelect?: AskChoiceSelect;
  /** Trusted host actions, carried by the form under __choiceAction. */
  readonly actions?: readonly { id: string; label: string }[];
}

/** One list of chosen or typed answers per question, in the order asked. */
export type AgentQuestionAnswer =
  | { readonly answered: true; readonly answers: readonly (readonly string[])[] }
  | { readonly answered: false; readonly reason?: string };

/** The host shows the agent's questions to a person and returns what they answered. */
export interface AgentQuestionPort {
  ask(questions: readonly AskChoiceQuestion[], context: { turnId: string; signal: AbortSignal }): Promise<AgentQuestionAnswer>;
}
