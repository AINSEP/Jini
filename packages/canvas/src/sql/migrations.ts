import type { MigrationStep } from '@jini-ai/core/contracts/storage';
import type { CanvasSqlKernel } from './kernel.js';
import { sql } from 'kysely';

// Text JSON preserves the same representation on SQLite and PostgreSQL. The revision column is
// independent so the store can fence a write without relying on dialect-specific JSON operators.
export const canvasInitialDdl = [
  'create table canvas_boards (id text primary key not null, revision bigint not null, snapshot_json text not null)',
  'create table canvas_checkpoints (board_id text not null references canvas_boards(id), checkpoint_id text not null, after_revision bigint not null, status text not null, record_json text not null, primary key (board_id, checkpoint_id))',
  'create index canvas_checkpoint_revision on canvas_checkpoints (board_id, after_revision)',
  'create table canvas_thumbnails (board_id text not null references canvas_boards(id), screen_id text not null, revision bigint not null, ref text not null, primary key (board_id, screen_id))',
] as const;

const thumbnailSignatureDdl = 'alter table canvas_thumbnails add column render_signature text';

export const canvasMigrations: readonly MigrationStep<CanvasSqlKernel<unknown>>[] = [{
  id: '0001_canvas_boards_and_checkpoints',
  checksum: 'd4c529de7a36e003e58cde61e496d93bbab407089a1560c33d51e315221e7b9c',
  up: async kernel => {
    for (const statement of canvasInitialDdl) await kernel.run(query => sql.raw(statement).execute(query));
  },
}, {
  // Legacy captures have no render identity and are treated as missing on the next read.
  id: '0002_canvas_thumbnail_render_signature',
  checksum: '8abae7047a7c38ca527a50104956e1998716fad7013e7cbb5fb02ac6c4c4b9d1',
  up: async kernel => {
    await kernel.run(query => sql.raw(thumbnailSignatureDdl).execute(query));
  },
}];
