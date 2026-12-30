/** The script shapes shared by the public fixture helper and the fixture processes it starts. */
export type LiveFixtureEngine = 'claude' | 'codex';
export type LiveFixtureOperation =
  | { kind: 'command'; command: string }
  | { kind: 'delete'; path: string; via?: 'shell' | 'native' };

export interface LiveFixtureReply {
  text: string;
  operations?: readonly LiveFixtureOperation[];
}
