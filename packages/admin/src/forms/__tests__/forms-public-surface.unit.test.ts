import { describe, expect, it } from 'vitest';
import * as forms from '../index.js';

describe('@jini-ai/admin/forms public surface', () => {
  it('exports exactly these runtime names', () => {
    expect(Object.keys(forms).sort()).toEqual([
      'FORMS_LIST_RESOURCE',
      'formDateDisplay',
      'formDatesLines',
      'formHtmlEmbed',
      'formHtmlStarter',
      'formsMessagesEn',
      'translateForms',
    ]);
  });
});
