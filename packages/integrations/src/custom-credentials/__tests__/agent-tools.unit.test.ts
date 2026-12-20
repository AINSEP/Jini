import { describe, expect, it } from 'vitest';
import { buildCustomCredentialsAgentToolCatalog, type CustomCredentialsAgentToolCopy } from '../agent-tools.js';

const copy: CustomCredentialsAgentToolCopy = {
  labelField: 'Label text',
  tools: { list: 'List text', verify: 'Verify text', makeRequest: 'Request text', setUsername: 'User text', writeFiles: 'Files text' },
  makeRequestFields: { method: 'M', url: 'U', headers: 'H', body: 'B' },
  setUsernameFields: { username: 'Name' },
  writeFilesFields: { owner: 'O', repo: 'R', branch: 'Br', commitMessage: 'CM', path: 'P', content: 'C', files: 'F' },
};
const ids = { list: 't_list', verify: 't_verify', makeRequest: 't_req', setUsername: 't_user', writeFiles: 't_files' };

function build(maxFiles = 7) {
  return buildCustomCredentialsAgentToolCatalog({ ids, permissions: { read: 'p.read', write: 'p.write' }, copy, writeFilesLimits: { maxFiles } });
}

describe('buildCustomCredentialsAgentToolCatalog', () => {
  it('names five tools with host ids, copy, risk and permission split', () => {
    expect(build().map(t => [t.name, t.description, t.sideEffects, t.authorization?.permission])).toEqual([
      ['t_list', `List text
Use when: You need to find a saved connection label or check its allowed hosts.
Don't use when: You need to test one credential. Use t_verify.
Arguments: No arguments.
Returns: credentials with saved metadata such as labels, base URLs, additional hosts, optional usernames, and timestamps. Matching plugin entries can include pluginId and usedFor.
Side effects: Reads metadata without decrypting credentials.
Fails when: ToolInputError for unexpected arguments. ForbiddenError if the caller lacks the required read permission.`, 'none', 'p.read'],
      ['t_verify', `Verify text
Use when: You need a credential check before relying on a saved connection.
Don't use when: You need to call a particular endpoint. Use t_req. To list saved labels, use t_list.
Arguments: Pass label from t_list.
Returns: status (valid, invalid, or unreachable), message, checkedAt, and optional authDiagnostic. Missing setup can return executed:false and credentialSetup.
Side effects: Makes a credentialed GET to the saved origin and may make an anonymous comparison request. Records an audit entry.
Fails when: ToolInputError or CredentialedRequestValidationError for invalid input. ForbiddenError if permission is denied. CustomCredentialNotFoundError when a missing label is not handled by setup recovery. An inconclusive check can return unreachable.`, 'none', 'p.read'],
      ['t_req', `Request text
Use when: You need a specific request to the service's allowed endpoint.
Don't use when: You only want to check if a saved connection works. Use t_verify. For a single commit containing file edits, use t_files.
Arguments: Pass label, method (GET, POST, PUT, PATCH, or DELETE), and url on an allowed origin. Optionally pass headers with string values and body as text. Authentication is attached on the server.
Returns: executed:true with status, redacted headers and bodyText, and optional authDiagnostic. Other results may report credentialSetup or confirmation cancellation.
Side effects: Sends an external request once authorized. DELETE waits for human confirmation. The provider may change its records. Requests are audited.
Fails when: ToolInputError for invalid requests or if DELETE has no confirmation channel. CredentialedRequestValidationError for invalid DELETE preflight. ForbiddenError if write permission is denied. Unapproved DELETE returns without sending.`, 'mutates-durable-state', 'p.write'],
      ['t_user', `User text
Use when: You need to fix the saved username for a provider that uses it for sign-in.
Don't use when: You want to test the credential. Use t_verify. To replace a token, use credential_save.
Arguments: Pass label and username. Use a non-empty string to set the name or null to clear it.
Returns: Updated credential metadata.
Side effects: Updates the saved account name without changing its token.
Fails when: ToolInputError or CustomCredentialValidationError for malformed or unexpected fields. CustomCredentialNotFoundError for a missing label. ForbiddenError if write permission is denied.`, 'mutates-durable-state', 'p.write'],
      ['t_files', `Files text
Use when: You want to create or update a batch of files using a saved credential.
Don't use when: You need a general API call. Use t_req. To verify the saved credential, use t_verify.
Arguments: Pass label, owner, repo, branch, commitMessage, and files with path and content for each file.
Returns: executed:true with commitSha, commitUrl, and filesWritten. An aborted or unsuccessful commit returns executed:false and reason, with message on commit failure.
Side effects: Checks the destination and submits a single commit against the planned branch state.
Fails when: ToolInputError for invalid file or target input. CustomCredentialNotFoundError for a missing label. ForbiddenError without write permission. Provider discovery and planning can throw Error.`, 'mutates-durable-state', 'p.write'],
    ]);
  });

  it('every schema is closed and label-bearing tools describe label with the shared copy', () => {
    const tools = build();
    for (const tool of tools) expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });
    expect(tools[0]!.inputSchema).toEqual({ type: 'object', additionalProperties: false, required: [], properties: {} });
    for (const tool of tools.slice(1)) expect((tool.inputSchema as { properties: { label: unknown } }).properties.label).toEqual({ type: 'string', description: 'Label text' });
    expect(tools[1]!.inputSchema).toMatchObject({ required: ['label'] });
  });

  it('make-request allows only the five methods and string headers', () => {
    expect(build()[2]!.inputSchema).toEqual({ type: 'object', additionalProperties: false, required: ['label', 'method', 'url'], properties: {
      label: { type: 'string', description: 'Label text' },
      method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], description: 'M' },
      url: { type: 'string', description: 'U' },
      headers: { type: 'object', additionalProperties: { type: 'string' }, description: 'H' },
      body: { type: 'string', description: 'B' },
    } });
  });

  it('set-username requires a username that may be null and has no token field', () => {
    const schema = build()[3]!.inputSchema as { required: string[]; properties: Record<string, unknown> };
    expect(schema.required).toEqual(['label', 'username']);
    expect(schema.properties).toEqual({ label: { type: 'string', description: 'Label text' }, username: { type: ['string', 'null'], description: 'Name' } });
  });

  it('write-files caps the file count at the host limit with closed file items', () => {
    const schema = build(3)[4]!.inputSchema as { required: string[]; properties: Record<string, Record<string, unknown>> };
    expect(schema.required).toEqual(['label', 'owner', 'repo', 'branch', 'commitMessage', 'files']);
    expect(schema.properties.files).toEqual({ type: 'array', minItems: 1, maxItems: 3, description: 'F', items: { type: 'object', additionalProperties: false, required: ['path', 'content'],
      properties: { path: { type: 'string', description: 'P' }, content: { type: 'string', description: 'C' } } } });
    expect([schema.properties.owner, schema.properties.repo, schema.properties.branch, schema.properties.commitMessage].map(p => p!.description)).toEqual(['O', 'R', 'Br', 'CM']);
  });
});
