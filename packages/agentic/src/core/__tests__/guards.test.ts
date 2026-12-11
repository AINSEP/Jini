import { describe, expect, it } from 'vitest';

import { findFieldFillRefusal, findFieldReadRefusal, normalizeAgentLabel } from '../index.js';
import { MAX_AGENT_LABEL_LENGTH, describeFieldReadRefusal, describeFieldRefusal } from '../guards.js';

describe('findFieldFillRefusal', () => {
  it('allows a field whose autocomplete is present but harmless', () => {
    // The loop must fall through when every token is benign, rather than only being exercised
    // by the absent-autocomplete path.
    expect(findFieldFillRefusal({ field: { type: 'text', autocomplete: 'off' } })).toBeNull();
    expect(findFieldFillRefusal({ field: { type: 'text', autocomplete: 'section-a given-name' } })).toBeNull();
  });

  it('allows an ordinary text field', () => {
    expect(findFieldFillRefusal({ field: { type: 'text', name: 'task' } })).toBeNull();
    expect(findFieldFillRefusal({ field: {} })).toBeNull();
  });

  it('refuses credential, payment and one-time-code fields', () => {
    expect(findFieldFillRefusal({ field: { type: 'password' } })).toBe('denied-type');
    expect(findFieldFillRefusal({ field: { type: 'PASSWORD' } })).toBe('denied-type');
    expect(findFieldFillRefusal({ field: { type: 'hidden' } })).toBe('denied-type');
    expect(findFieldFillRefusal({ field: { type: 'file' } })).toBe('denied-type');
    expect(findFieldFillRefusal({ field: { type: 'text', autocomplete: 'cc-number' } })).toBe('denied-autocomplete');
    expect(findFieldFillRefusal({ field: { type: 'text', autocomplete: 'section-a cc-csc' } })).toBe('denied-autocomplete');
    expect(findFieldFillRefusal({ field: { type: 'text', autocomplete: 'one-time-code' } })).toBe('denied-autocomplete');
  });

  it('catches a comma-separated autocomplete value, not just a space-separated one', () => {
    // Regression: `autocomplete.split(/\s+/)` turned "new-password,current-password" into one
    // unrecognized token, so a comma-joined value (spec-invalid HTML, but markup an
    // attacker-controlled page can trivially emit) bypassed the guard for both a password token
    // and a card token.
    expect(findFieldFillRefusal({ field: { type: 'text', autocomplete: 'new-password,current-password' } }))
      .toBe('denied-autocomplete');
    expect(findFieldFillRefusal({ field: { type: 'text', autocomplete: 'cc-number,cc-csc' } })).toBe('denied-autocomplete');
    // Still sound for the ordinary space-separated, section-scoped grammar.
    expect(findFieldFillRefusal({ field: { type: 'text', autocomplete: 'section-blue shipping cc-number' } }))
      .toBe('denied-autocomplete');
  });

  it('refuses a secret-looking field even when type and autocomplete are innocent', () => {
    // The case an allowlist alone misses: the field carries a handle and looks like plain text.
    expect(findFieldFillRefusal({ field: { type: 'text', name: 'csrf_token' } })).toBe('suspicious-name');
    expect(findFieldFillRefusal({ field: { type: 'text', id: 'user-apikey' } })).toBe('suspicious-name');
    expect(findFieldFillRefusal({ field: { type: 'text', name: 'cardnumber' } })).toBe('suspicious-name');
  });

  it('sees through the separator a field name happens to use', () => {
    // These are the same field under three conventions, and the guard has to agree about all
    // three. It previously matched only the run-together spelling, which is the rarest one.
    for (const name of ['card-number', 'card_number', 'cardNumber']) {
      expect(findFieldFillRefusal({ field: { type: 'text', name } })).toBe('suspicious-name');
    }
    for (const name of ['api_key', 'api-key', 'apiKey', 'credit_card', 'one.time.otp']) {
      expect(findFieldFillRefusal({ field: { type: 'text', name } })).toBe('suspicious-name');
    }
    // Squashing separators must not start refusing ordinary fields.
    for (const name of ['full-name', 'work_email', 'teamSize', 'street-address']) {
      expect(findFieldFillRefusal({ field: { type: 'text', name } })).toBeNull();
    }
  });

  it('folds a fullwidth homoglyph before squashing, instead of deleting it', () => {
    // Regression: squashSeparators used to delete any non-ASCII character rather than fold it,
    // so replacing one letter of "password" with its fullwidth look-alike left "assword" behind
    // — a real letter short of matching. Fullwidth forms fold to plain ASCII under NFKC.
    expect(findFieldFillRefusal({ field: { type: 'text', name: 'ｐassword' } })).toBe('suspicious-name');
    // An accented look-alike folds the same way once its combining mark is stripped.
    expect(findFieldFillRefusal({ field: { type: 'text', name: 'pásswörd' } })).toBe('suspicious-name');
  });

  it('KNOWN LIMITATION: a Cyrillic look-alike still bypasses the guard', () => {
    // Not a passing guarantee — the opposite. NFKC has no cross-script confusables table:
    // Cyrillic а (U+0430) stays a distinct codepoint from Latin a after NFKC, so this still
    // squashes to something other than "password" and is NOT caught. Closing this needs an
    // explicit confusables-folding table (e.g. Unicode TR39's), not attempted here.
    const cyrillicLookalike = `pаssword`; // Cyrillic а (U+0430), not Latin a (U+0061)
    expect(findFieldFillRefusal({ field: { type: 'text', name: cyrillicLookalike } })).toBeNull();
  });

  it('still refuses a zero-width character inserted into a trigger word', () => {
    // Contrast with the homoglyph case: deleting a zero-width character (rather than a visible
    // look-alike) leaves the real letters intact, so this was never broken. Kept here so a
    // future refactor of squashSeparators cannot regress it silently.
    expect(findFieldFillRefusal({ field: { type: 'text', name: 'pass​word' } })).toBe('suspicious-name');
  });

  it('reads sensitivity from accessibleLabels when name/id carry none at all', () => {
    // The case an allowlist and a name/id check both miss: a form builder or CMS emitting
    // name="field_47" next to a visible "Card number" label. Before accessibleLabels was wired
    // into the guard, this field was invisible to it.
    expect(findFieldFillRefusal({ field: { type: 'text', name: 'field_47' } })).toBeNull();
    expect(findFieldFillRefusal({ field: { type: 'text', name: 'field_47', accessibleLabels: ['Card number'] } }))
      .toBe('suspicious-name');
    expect(findFieldReadRefusal({ field: { type: 'text', id: 'f1', accessibleLabels: ['Auth token'] } }))
      .toBe('suspicious-name');
    // Separator conventions in the label are squashed identically to name/id.
    expect(findFieldFillRefusal({ field: { type: 'text', accessibleLabels: ['CVV Code'] } })).toBe('suspicious-name');
  });

  // Regression (2026-07-29 audit): the driver resolves a field's visible naming from several
  // places — `aria-label`, `placeholder`, an associated `<label>` — and used to hand the guard
  // only whichever resolved FIRST. A page could therefore mask a sensitive field behind a benign
  // one: `<label for=f>Card number</label><input id=f name=field_47 placeholder="Enter value">`
  // reached this guard as the single label "Enter value" and its value was reported verbatim.
  it('judges every naming source, so a benign label cannot mask a sensitive one', () => {
    expect(findFieldReadRefusal({ field: {
      type: 'text',
      name: 'field_47',
      accessibleLabels: ['Enter value', 'Card number'],
    } })).toBe('suspicious-name');
    expect(findFieldFillRefusal({ field: {
      type: 'text',
      name: 'field_47',
      accessibleLabels: ['Enter value', 'Card number'],
    } })).toBe('suspicious-name');
  });

  it('judges each naming source on its own rather than concatenating them', () => {
    // Squashing runs per label, not over a joined string: "Address" + "Snapshot" concatenates to
    // "addresssnapshot", which contains "ssn". Two innocuous labels must not combine into a
    // trigger word across their boundary.
    expect(findFieldReadRefusal({ field: { type: 'text', accessibleLabels: ['Address', 'Snapshot'] } })).toBeNull();
    // ...while each one is still judged in full.
    expect(findFieldReadRefusal({ field: { type: 'text', accessibleLabels: ['Address', 'SSN'] } })).toBe('suspicious-name');
  });

  it('does not refuse ordinary fields that happen to contain pin/pan as a substring', () => {
    // Guards against a future edit adding bare "pin" or "pan" to SUSPICIOUS_NAME: both are real
    // PCI/banking terms, but as bare substrings they collide with ordinary field names once
    // separators are squashed out — "shipping" contains "pin", "company" contains "pan".
    expect(findFieldFillRefusal({ field: { type: 'text', name: 'shipping_address' } })).toBeNull();
    expect(findFieldFillRefusal({ field: { type: 'text', name: 'company_name' } })).toBeNull();
    expect(findFieldReadRefusal({ field: { type: 'text', id: 'shipping-address' } })).toBeNull();
    expect(findFieldReadRefusal({ field: { type: 'text', accessibleLabels: ['Company name'] } })).toBeNull();
  });

  it('catches the additional credential/payment/recovery spellings', () => {
    for (const name of [
      'cc-number', 'card_num', 'account_number', 'routing_number', 'iban', 'sort_code',
      'security_code', 'passphrase', 'private_key', 'client_secret', 'access_key', 'secret_key',
      'recovery_code', 'backup_code', 'mfa_code',
    ]) {
      expect(findFieldFillRefusal({ field: { type: 'text', name } })).toBe('suspicious-name');
    }
  });

  it('refuses fields the user could not type into either', () => {
    expect(findFieldFillRefusal({ field: { type: 'text', readOnly: true } })).toBe('read-only');
    expect(findFieldFillRefusal({ field: { type: 'text', disabled: true } })).toBe('disabled');
  });

  it('matches token and routing on whole segments, not substrings', () => {
    for (const name of ['token', 'csrf_token', 'accessToken', 'api-token', 'x-auth-token', 'token_value',
      'routingNumber', 'routing_no', 'routing-code', 'routing_transit', 'routingnumber']) {
      expect(findFieldFillRefusal({ field: { type: 'text', name } })).toBe('suspicious-name');
    }
    for (const name of ['tokens', 'design_tokens', 'tokenizer', 'tokenCount', 'token_count', 'routing', 'routingRules', 'routing_rules']) {
      expect(findFieldFillRefusal({ field: { type: 'text', name } })).toBeNull();
      expect(findFieldReadRefusal({ field: { type: 'text', id: name } })).toBeNull();
    }
    expect(findFieldReadRefusal({ field: { type: 'text', accessibleLabels: ['Access token'] } })).toBe('suspicious-name');
    expect(findFieldReadRefusal({ field: { type: 'text', accessibleLabels: ['Design tokens'] } })).toBeNull();
    // Type and autocomplete checks are independent of the name relaxation.
    expect(findFieldFillRefusal({ field: { type: 'password', name: 'design_tokens' } })).toBe('denied-type');
    expect(findFieldFillRefusal({ field: { type: 'text', name: 'routingRules', autocomplete: 'one-time-code' } })).toBe('denied-autocomplete');
  });

  it('refuses controls that hold no text, pointing at the verb that does work', () => {
    // Filling a checkbox sets the string it submits when ticked and leaves `checked` alone — a
    // write that succeeds and accomplishes nothing, which a caller never retries.
    for (const type of ['checkbox', 'radio', 'submit', 'reset', 'button']) {
      expect(findFieldFillRefusal({ field: { type, name: 'agree' } })).toBe('not-text');
    }
    expect(describeFieldRefusal({ refusal: 'not-text' })).toMatch(/click verb/);
    // Reading one is fine — only writing is meaningless.
    expect(findFieldReadRefusal({ field: { type: 'checkbox', name: 'agree' } })).toBeNull();
  });

  it('still allows the value-bearing input types that are not plain text', () => {
    for (const type of ['range', 'color', 'date', 'time', 'number', 'select']) {
      expect(findFieldFillRefusal({ field: { type, name: 'f' } })).toBeNull();
    }
  });

  it('is the read guard plus the two refusals that are only about writing', () => {
    // Anything an agent may not read is certainly not something it may overwrite...
    expect(findFieldReadRefusal({ field: { type: 'password' } })).toBe('denied-type');
    expect(findFieldFillRefusal({ field: { type: 'password' } })).toBe('denied-type');
    // ...but read-only and disabled say nothing about whether the value is a secret, so reading
    // one back is fine. Conflating the two would hide ordinary values for no benefit.
    expect(findFieldReadRefusal({ field: { type: 'text', readOnly: true } })).toBeNull();
    expect(findFieldFillRefusal({ field: { type: 'text', readOnly: true } })).toBe('read-only');
    expect(findFieldReadRefusal({ field: { type: 'text', disabled: true } })).toBeNull();
    expect(findFieldFillRefusal({ field: { type: 'text', disabled: true } })).toBe('disabled');
  });

  it('describes every read refusal it can return, in read terms', () => {
    const refusals = [
      findFieldReadRefusal({ field: { type: 'hidden' } }),
      findFieldReadRefusal({ field: { autocomplete: 'cc-csc' } }),
      findFieldReadRefusal({ field: { name: 'auth_token' } }),
    ];
    for (const refusal of refusals) {
      expect(refusal).not.toBeNull();
      expect(describeFieldReadRefusal({ refusal: refusal! }).length).toBeGreaterThan(5);
    }
    expect(describeFieldReadRefusal({ refusal: 'denied-type' })).toMatch(/readable/);
  });

  it('describes every refusal it can return', () => {
    const refusals = [
      findFieldFillRefusal({ field: { type: 'password' } }),
      findFieldFillRefusal({ field: { autocomplete: 'cc-exp' } }),
      findFieldFillRefusal({ field: { name: 'secret' } }),
      findFieldFillRefusal({ field: { readOnly: true } }),
      findFieldFillRefusal({ field: { disabled: true } }),
    ];
    for (const refusal of refusals) {
      expect(refusal).not.toBeNull();
      expect(describeFieldRefusal({ refusal: refusal! }).length).toBeGreaterThan(5);
    }
  });
});

describe('normalizeAgentLabel', () => {
  it('collapses whitespace and reports untruncated text', () => {
    expect(normalizeAgentLabel({ raw: '  Water   the\n window plants ' })).toEqual({
      text: 'Water the window plants',
      truncated: false,
    });
  });

  it('strips control characters and bidirectional overrides', () => {
    // U+202E flips rendering order, so page text can read differently from how it displays.
    const hostile = 'Delete\u202Eaccount\u0007 \u200B now';
    const { text } = normalizeAgentLabel({ raw: hostile });
    expect(text).not.toMatch(/[\u0000-\u001F\u200B-\u200F\u202A-\u202E]/);
    expect(text).toBe('Delete account now');
  });

  it('caps long labels and flags the truncation', () => {
    const long = 'a'.repeat(MAX_AGENT_LABEL_LENGTH + 50);
    const result = normalizeAgentLabel({ raw: long });
    expect(result.text).toHaveLength(MAX_AGENT_LABEL_LENGTH);
    expect(result.truncated).toBe(true);
  });

  it('honors a custom cap', () => {
    expect(normalizeAgentLabel({ raw: 'abcdef' }, { maxLength: 3 })).toEqual({ text: 'abc', truncated: true });
  });
});
