import { fakeLatencyDelay } from '../../utils/fake-latency.js';
import type { SkillDetail, SkillFileEntry, SkillSummary } from './types.js';
import type { SkillsPort, SkillWritePayload } from './ports.js';
import { omitKeys } from '@jini-ai/core/records';

export interface FakeSkillsPortOptions {
  /** Seed skills, body included. Defaults to one built-in demo skill. */
  skills?: readonly SkillDetail[];
  /** Seed file trees, keyed by skill id. Defaults to none. */
  files?: Readonly<Record<string, readonly SkillFileEntry[]>>;
  /** Simulated network latency in ms; 0 (default) resolves synchronously. */
  latencyMs?: number;
}

const DEFAULT_FAKE_SKILLS: readonly SkillDetail[] = [
  {
    id: 'skill-summarize',
    name: 'summarize',
    description: 'Summarizes long documents into a short brief.',
    triggers: ['summarize', 'tl;dr'],
    mode: 'assistant',
    source: 'built-in',
    body: '# Summarize\n\n1. Read the document.\n2. Write a short brief.',
  },
];

function toSummary(detail: SkillDetail): SkillSummary {
  return omitKeys({ source: detail, keys: ['body'] });
}

/**
 * An in-memory test/demo double. Per this package's established convention
 * (see `execution/dependencies.ts`, `integrations/dependencies.ts`), ships a
 * fake rather than a real transport — a real host supplies its own
 * `SkillsPort` pointed at its own skill registry.
 */
export function createFakeSkillsPort(options: FakeSkillsPortOptions = {}): SkillsPort {
  const skills = new Map<string, SkillDetail>((options.skills ?? DEFAULT_FAKE_SKILLS).map((skill) => [skill.id, { ...skill }]));
  let nextFakeId = 1;
  function takeFakeSkillId(): string {
    let id: string;
    do { id = `fake-skill-${nextFakeId++}`; } while (skills.has(id));
    return id;
  }
  const files = new Map<string, readonly SkillFileEntry[]>(Object.entries(options.files ?? {}));
  const delay = fakeLatencyDelay({}, { latencyMs: options.latencyMs });

  return {
    ...fakeSkillReads({ skills, files, delay }),
    createSkill(payload: SkillWritePayload) {
      const id = takeFakeSkillId();
      const detail: SkillDetail = {
        id,
        name: payload.name,
        description: payload.description ?? '',
        triggers: payload.triggers,
        mode: 'assistant',
        source: 'user',
        body: payload.body,
      };
      skills.set(id, detail);
      return delay({ value: { ...detail } });
    },
    updateSkill(id: string, payload: SkillWritePayload) {
      const existing = skills.get(id);
      if (!existing) return Promise.reject(new Error(`Unknown skill: ${id}`));
      // A built-in edit writes a NEW user-owned shadow copy, same as the
      // origin — the requested id is never mutated in place.
      const targetId = existing.source === 'user' ? id : takeFakeSkillId();
      const detail: SkillDetail = {
        ...existing,
        id: targetId,
        name: payload.name,
        description: payload.description ?? '',
        triggers: payload.triggers,
        source: 'user',
        body: payload.body,
      };
      skills.set(targetId, detail);
      return delay({ value: { ...detail } });
    },
    deleteSkill(id: string) {
      if (!skills.has(id)) return Promise.reject(new Error(`Unknown skill: ${id}`));
      skills.delete(id);
      return delay({ value: undefined });
    },
  };
}

function fakeSkillReads({ skills, files, delay }: { skills: Map<string, SkillDetail>; files: Map<string, readonly SkillFileEntry[]>; delay: ReturnType<typeof fakeLatencyDelay> }): Pick<SkillsPort, 'listSkills' | 'fetchSkillDetail' | 'fetchSkillFiles'> {
  return {
    listSkills() {
      return delay({ value: [...skills.values()].map(toSummary) });
    },
    fetchSkillDetail(id: string) {
      const detail = skills.get(id);
      if (!detail) return Promise.reject(new Error(`Unknown skill: ${id}`));
      return delay({ value: { ...detail } });
    },
    fetchSkillFiles(id: string) {
      return delay({ value: [...(files.get(id) ?? [])] });
    }
  };
}
