/**
 * @file Characterization pins for existing Google Workspace plugin files that the Sheets admin tools
 * (lot G12) extend: the safe error table in `lib/request-policy.mjs` (new codes are added, none of
 * these may change) and the `account_info` entry of `jini-agent-tools.json` (including its authored discovery and unchanged execution contract). Green on the files before the Sheets admin tools landed.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { GoogleWorkspaceError, classifyFailure } from '../lib/request-policy.mjs';

/** Every code that existed before G12 with its retryable flag and next action. */
const EXISTING_CODES = {
  'invalid-request': [false, 'fix-request'],
  'not-connected': [false, 'connect'],
  'reconnect-required': [false, 'reconnect'],
  'account-changed': [false, 'review-account'],
  'missing-permission': [false, 'grant-permission'],
  'file-not-granted': [false, 're-pick-file'],
  'access-denied': [false, 're-pick-file'],
  'admin-policy': [false, 'contact-admin'],
  'conflict': [true, 'retry-later'],
  'quota-delay': [true, 'retry-later'],
  'service-unavailable': [true, 'retry-later'],
  'network-error': [true, 'retry-later'],
  'uncertain-outcome': [false, 'review-outcome'],
  'unexpected-response': [false, 'report'],
  'product-disabled': [false, 'enable-product'],
};

test('request-policy: every existing safe code keeps its retryable flag, next action and default not-applied outcome', () => {
  for (const [code, [retryable, nextAction]] of Object.entries(EXISTING_CODES)) {
    const json = new GoogleWorkspaceError({ code }).toJSON();
    assert.deepEqual({ code: json.code, retryable: json.retryable, nextAction: json.nextAction, outcome: json.outcome }, { code, retryable, nextAction, outcome: 'not-applied' }, code);
  }
});

test('request-policy: an unknown write outcome stays uncertain-outcome and a 5xx read stays a retryable service-unavailable', () => {
  assert.equal(classifyFailure({ kind: 'write', status: 503 }).code, 'uncertain-outcome');
  assert.equal(classifyFailure({ kind: 'idempotent-write', status: 503 }).outcome, 'unknown');
  assert.equal(classifyFailure({ kind: 'read', status: 503 }).code, 'service-unavailable');
});

test('jini-agent-tools.json: account_info remains first and keeps its read-only execution contract', async () => {
  const file = JSON.parse(await readFile(new URL('../jini-agent-tools.json', import.meta.url), 'utf8'));
  assert.equal(file.schemaVersion, 1);
  assert.deepEqual(file.tools[0], {
    "name": "account_info",
    "purpose": "See which Google account is connected to this workspace.",
    "description": "See which Google account is connected to this workspace.\nUse when: You need to check whose account a connection uses before opening or changing a spreadsheet.\nDon't use when: You want to open a specific spreadsheet. Use Open an existing spreadsheet.\nArguments: Use the connection reference shown in connection status. Show which Google account a Google Workspace connection is signed in as. Pass the connectionRef from the connection status. Returns the account label only, never a token.\nReturns: The connected account label.\nSide effects: Reads information without editing the spreadsheet.\nFails when: The connection is unavailable, the connected account lacks access, or Google refuses the request.",
    "metadata": {
      "title": "Check the Google account",
      "search": {
        "keywords": "google account email identity signed login connection workspace profile",
        "queries": [
          "Which Google account am I connected as?",
          "Is my work Google login the one linked here?",
          "Show me the email on this Workspace connection."
        ]
      }
    },
    "effect": "read",
    "module": "tools/account-info.mjs",
    "inputSchema": {
      "type": "object",
      "examples": [
        {
          "connectionRef": "example-connection"
        }
      ],
      "required": [
        "connectionRef"
      ],
      "additionalProperties": false,
      "properties": {
        "connectionRef": {
          "description": "Connection reference shown in Google Workspace connection status.",
          "type": "string",
          "minLength": 1,
          "maxLength": 512
        }
      }
    }
  });
});
