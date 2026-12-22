/**
 * Refusal for work only a person can set up, such as starting a control session. Hosts match on `code`;
 * the message is for people.
 */
export class ComputerUseRefusal extends Error {
  readonly code = 'HUMAN_REQUIRED';

  constructor(message = 'A person must start computer control in the app before this tool can run.') {
    super(message);
    this.name = 'ComputerUseRefusal';
  }
}
