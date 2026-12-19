function withinComment(char, state) {
  // Escaped parentheses arrive as two-character tokens and cannot affect nesting.
  if (char === '(') state.depth += 1;
  if (char === ')') state.depth -= 1;
}

function withinQuote(char, state) {
  state.section += char;
  // Quotes escaped by a backslash arrive as a single two-character token.
  if (char === '"') state.quoted = false;
}

function atTopLevel(char, state) {
  switch (char) {
    case '(':
      state.depth = 1;
      state.section += ' ';
      return;
    case ')':
      state.invalid = true;
      return;
    case '"':
      state.quoted = true;
      state.section += char;
      return;
    case ';':
      state.sections.push(state.section.trim());
      state.section = '';
      return;
    default:
      state.section += char;
  }
}

function parseSectionToken(char, state) {
  if (state.depth > 0) {
    withinComment(char, state);
    return;
  }
  if (state.quoted) {
    withinQuote(char, state);
    return;
  }
  // A backslash escapes syntax only inside a comment or quoted value.
  if (char.startsWith('\\') && char.length === 2) {
    atTopLevel(char[0], state);
    atTopLevel(char[1], state);
    return;
  }
  atTopLevel(char, state);
}

/** Separate authentication results while masking nested comments and preserving quoted values. */
function authenticationSections(value) {
  const state = { sections: [], section: '', quoted: false, depth: 0, invalid: false };
  // Split only significant syntax. Outside comments and quoted strings, a backslash is literal.
  for (const [char] of value.matchAll(/\\[\s\S]|["();]|[^\\"();]+|\\/gu)) {
    parseSectionToken(char, state);
  }
  // Reject truncated or malformed authentication headers.
  return state.invalid || state.quoted || state.depth > 0 ? [] : [...state.sections, state.section.trim()];
}

function fromDomain(result) {
  const tokens = result.match(/(?:[^\s"]|"(?:[^"\\]|\\.)*")+/gu) ?? [];
  const from = tokens.filter(token => /^header\.from=/iu.test(token));
  // Duplicate properties make the result ambiguous.
  return from.length === 1 ? from[0].slice('header.from='.length).replace(/^"|"$/gu, '').toLowerCase() : undefined;
}

export function hasAlignedDmarc(value, authservId, domain) {
  // Only the first Authentication-Results header is trusted by the configured mailbox.
  if (!value || value.length > 4096) return false;
  const [service, ...results] = authenticationSections(value);
  if (service?.toLowerCase().split(/\s+/u)[0] !== authservId) return false;
  const dmarc = results.filter(result => /^dmarc(?:\/\d+)?\s*=/iu.test(result));
  if (dmarc.length !== 1 || !/^dmarc(?:\/\d+)?\s*=\s*pass(?:\s|$)/iu.test(dmarc[0])) return false;
  return fromDomain(dmarc[0]) === domain;
}
