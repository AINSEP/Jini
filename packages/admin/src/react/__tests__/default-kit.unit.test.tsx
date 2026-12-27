import { fireEvent, render, screen } from '@testing-library/react';
import { FetchQueryProvider } from '@jini-ai/ui/fetch-query';
import { expect, it, vi } from 'vitest';
import { createDefaultAdminKit } from '../default-kit.js';
import { AdminKitProvider, Button, useAdminKit, useFetchQuery } from '../kit.js';

function LoadedRecord() {
  const kit = useAdminKit();
  const locale = kit.hooks.useAdminLocale({});
  const request = useFetchQuery({ key: ['record'], fetch: async () => 'Record' });
  return <span>{locale} {request.data}</span>;
}

it('mounts the stock admin kit with the real query and button bindings', async () => {
  const kit = createDefaultAdminKit({ hooks: { useAdminLocale: () => 'es' } });
  const save = vi.fn();
  render(<FetchQueryProvider><AdminKitProvider kit={kit}>
    <LoadedRecord />
    <Button onPress={save}>Save</Button>
  </AdminKitProvider></FetchQueryProvider>);

  expect(await screen.findByText('es Record')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  expect(save).toHaveBeenCalledTimes(1);
});

it('keeps the stock chat bindings when the host replaces its conversation list', () => {
  const ConversationList = () => <p>Host conversations</p>;
  const base = createDefaultAdminKit();
  const overridden = createDefaultAdminKit({ chat: { ConversationList } });
  if (!base.chat || !overridden.chat) throw new Error('The default kit should include chat.');
  expect(overridden.chat.ConversationList).toBe(ConversationList);
  expect(overridden.chat.ChatPane).toBe(base.chat.ChatPane);
  expect(createDefaultAdminKit({ chat: false, mediaProviders: false })).toMatchObject({ chat: false, mediaProviders: false });
});

it('uses the canvas source parser and leaves the visual editor optional', () => {
  const { values, components } = createDefaultAdminKit();
  expect(components.HtmlEditor).toBeUndefined();
  expect(values.findEditorBlockOpening({
    html: '<p class="sample">Draft</p>',
    target: { occurrenceIndex: 0, tagName: 'p' },
  })).toEqual({ start: 0, end: 18, openingTag: '<p class="sample">' });
});

it('binds the shared markdown renderer to the admin string input', () => {
  const { values } = createDefaultAdminKit();
  expect(values.renderMarkdownToSafeHtml('**Draft**')).toContain('<strong>Draft</strong>');
});
