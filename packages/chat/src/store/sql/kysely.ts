import { chatSqlPeer } from './peer.js';

export const { sql } = await chatSqlPeer('kysely', () => import('kysely'));
