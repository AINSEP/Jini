import { describe, expect, it } from 'vitest';
import { toolMetadata as comments } from '../comments.js';
import { toolMetadata as entries } from '../entries.js';
import { toolMetadata as members } from '../members.js';
import { toolMetadata as newsletter } from '../newsletter.js';

describe('tools that publish or send', () => {
  it.each([
    ['members_request_magic_link', members.members_request_magic_link],
    ['newsletter_send_test', newsletter.newsletter_send_test],
    ['newsletter_resend_confirmation', newsletter.newsletter_resend_confirmation],
  ])('%s is declared as a planned publication', (_id, metadata) => {
    expect(metadata.approval).toEqual({ class: 'publish', confirmation: 'plan' });
  });

  it.each([
    ['comments_approve_comment', comments.comments_approve_comment],
    ['comments_restore_comment', comments.comments_restore_comment],
    ['collections_entry_publish', entries.collections_entry_publish],
  ])('%s is undoable and stays a direct edit, with no card', (_id, metadata) => {
    expect(metadata.approval).toEqual({ class: 'edit', confirmation: 'direct' });
  });

  it.each([
    ['comments_mark_comment_spam', comments.comments_mark_comment_spam],
    ['collections_entry_unpublish', entries.collections_entry_unpublish],
  ])('%s stays a direct visibility edit', (_id, metadata) => {
    expect(metadata.approval).toEqual({ class: 'edit', confirmation: 'direct' });
  });
});
