import { CommandRefusal } from '../command-errors.js';
import type { DatabaseSync } from 'node:sqlite';
import type { LibraryItem } from '../core/library-ports.js';
import type { PdfSignatureAppearance, PdfSigningCertificate } from '../index.js';
import type { PdfSigningDraft, PdfSigningTarget } from '../workspace.js';

const schema = `CREATE TABLE IF NOT EXISTS pdf_signing_drafts (
    source_id TEXT PRIMARY KEY REFERENCES library_items(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, data TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS pdf_signing_appearance (
    id INTEGER PRIMARY KEY CHECK (id = 1), appearance TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS pdf_signing_audit (
    id TEXT PRIMARY KEY, source_id TEXT NOT NULL, signed_id TEXT NOT NULL,
    source_sha256 TEXT NOT NULL, signed_sha256 TEXT NOT NULL, finalized_at TEXT NOT NULL,
    actor TEXT NOT NULL, fields TEXT NOT NULL
  ) STRICT;`;

export function signingStore(db: DatabaseSync) {
  db.exec(schema);
  const getDraft = db.prepare('SELECT data FROM pdf_signing_drafts WHERE source_id = ?');
  const writeDraft = db.prepare(`INSERT INTO pdf_signing_drafts VALUES (?, ?, ?)
    ON CONFLICT(source_id) DO UPDATE SET revision = excluded.revision, data = excluded.data`);
  const getSaved = db.prepare('SELECT appearance FROM pdf_signing_appearance WHERE id = 1');
  const writeSaved = db.prepare('INSERT OR REPLACE INTO pdf_signing_appearance VALUES (1, ?)');
  const deleteSaved = db.prepare('DELETE FROM pdf_signing_appearance WHERE id = 1');
  const audit = db.prepare('INSERT INTO pdf_signing_audit VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const read = (id: string): PdfSigningDraft => {
    const row = getDraft.get(id);
    return row ? JSON.parse(row.data as string) as PdfSigningDraft : { revision: 0, fields: [], appearances: {} };
  };
  const requireRevision = ({ id, revision }: PdfSigningTarget) => {
    const draft = read(id);
    if (draft.revision !== revision) throw new CommandRefusal('INPUT', 'The signing draft changed. Reload it and try again.');
    return draft;
  };
  const write = (id: string, draft: PdfSigningDraft) => {
    writeDraft.run(id, draft.revision, JSON.stringify(draft));
    return draft;
  };
  const commit = ({ id, revision, item, certificate, actor, prepared }: PdfSigningTarget & {
    item: LibraryItem; certificate: PdfSigningCertificate; actor: 'user' | 'agent'; prepared?: PdfSigningDraft | undefined;
  }) => {
    const current = requireRevision({ id, revision });
    const draft = prepared ?? current;
    const fields = draft.fields.map(({ id, page, kind, signer, required, value }) => ({ id, page, kind, signer, required, at: value?.at }));
    audit.run(certificate.id, id, item.id, certificate.sourceHash, item.sha256, certificate.finalizedAt, actor, JSON.stringify(fields));
    write(id, { ...draft, revision: revision + 1, appearances: {}, signedCopy: { id: item.id, name: item.name, status: 'local', signed: true } });
  };
  return {
    read, requireRevision, write, commit,
    saved: (): PdfSignatureAppearance | null => {
      const row = getSaved.get();
      return row ? JSON.parse(row.appearance as string) as PdfSignatureAppearance : null;
    },
    adopt: (appearance: PdfSignatureAppearance | null) => {
      if (appearance) writeSaved.run(JSON.stringify(appearance));
      else deleteSaved.run();
    },
  };
}

export type PdfSigningRepository = ReturnType<typeof signingStore>;
