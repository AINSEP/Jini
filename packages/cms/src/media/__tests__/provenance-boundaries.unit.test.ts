import { describe, expect, it } from 'vitest';
import { safeMediaProvenance } from '../provenance.js';
import { MediaValidationError, type MediaProvenance } from '../types.js';

describe('safe media origin metadata', () => {
  it('defaults to upload and keeps explicit origins without adding a path', () => {
    expect(safeMediaProvenance({})).toEqual({ kind: 'upload' });
    expect(safeMediaProvenance({ source: { kind: 'upload' } })).toEqual({ kind: 'upload' });
    expect(safeMediaProvenance({ source: { kind: 'generated' } })).toEqual({ kind: 'generated' });
  });

  it.each(['upload', 'generated', 'picked-folder'] as const)('normalizes safe relative %s paths without mutating input', kind => {
    const source = { kind, path: 'brand\\caf%C3%A9.png' };
    expect(safeMediaProvenance({ source })).toEqual({ kind, path: 'brand/café.png' });
    expect(source).toEqual({ kind, path: 'brand\\caf%C3%A9.png' });
  });

  it.each(['%', '/private/file', '~/file', 'C:\\file', '../file', './file', 'a/../file',
    'a//file', 'a/', 'a%00file', 'a%7ffile', 'a?secret', 'a#secret', 'a%252efile', ''])
    ('rejects unsafe local path %j', path => {
      expect(() => safeMediaProvenance({ source: { kind: 'picked-folder', path } })).toThrow(MediaValidationError);
      expect(() => safeMediaProvenance({ source: { kind: 'generated', path } }))
        .toThrow('source path must be a safe relative path');
    });

  it.each(['http', 'https'])('removes credentials, query and fragment from %s origins', protocol => {
    const source = { kind: 'url' as const, url: `${protocol}://user:password@example.com/a%20b?token=secret#private` };
    expect(safeMediaProvenance({ source })).toEqual({ kind: 'url', url: `${protocol}://example.com/a%20b` });
    expect(source.url).toContain('user:password@');
  });

  it.each(['not a URL', 'file:///private/file', 'data:text/plain,secret'])('rejects invalid URL origin %j', url => {
    expect(() => safeMediaProvenance({ source: { kind: 'url', url } })).toThrow('source URL must be HTTP or HTTPS');
  });

  it('turns a URL origin whose url accessor throws into a validation error', () => {
    const source = { kind: 'url', get url(): string { throw new Error('host accessor failed'); } } as MediaProvenance;
    expect(() => safeMediaProvenance({ source })).toThrow(MediaValidationError);
    expect(() => safeMediaProvenance({ source })).toThrow('source URL must be HTTP or HTTPS');
  });

  it('keeps the model and vendor that generated an asset, alone or beside a path', () => {
    expect(safeMediaProvenance({ source: { kind: 'generated', model: 'gpt-image-2', provider: 'openai' } }))
      .toEqual({ kind: 'generated', model: 'gpt-image-2', provider: 'openai' });
    expect(safeMediaProvenance({ source: { kind: 'generated', path: 'a/b.png', model: 'nano-banana-pro', provider: 'google' } }))
      .toEqual({ kind: 'generated', path: 'a/b.png', model: 'nano-banana-pro', provider: 'google' });
    expect(safeMediaProvenance({ source: { kind: 'generated', model: 'flux-2' } })).toEqual({ kind: 'generated', model: 'flux-2' });
  });

  it('never carries generator labels onto an upload origin', () => {
    const source = { kind: 'upload', model: 'gpt-image-2', provider: 'openai' } as unknown as MediaProvenance;
    expect(safeMediaProvenance({ source })).toEqual({ kind: 'upload' });
  });

  it.each(['', ' ', 'a\nb', 'a\u0000b', 'x'.repeat(201)])('rejects an unsafe generator label %j', label => {
    expect(() => safeMediaProvenance({ source: { kind: 'generated', model: label, provider: 'openai' } }))
      .toThrow('generated image model and vendor must be short plain labels');
    expect(() => safeMediaProvenance({ source: { kind: 'generated', model: 'gpt-image-2', provider: label } }))
      .toThrow(MediaValidationError);
  });

  it('rejects an unknown runtime kind', () => {
    expect(() => safeMediaProvenance({ source: { kind: 'external' } as unknown as MediaProvenance }))
      .toThrow('unknown source kind');
  });
});

describe('derived media lineage', () => {
  it('detaches ordered source IDs and nested operation settings', () => {
    const sourceIds = ['second', 'first'];
    const params = { crop: { width: 50 } };
    const provenance = safeMediaProvenance({ source: { kind: 'derived', operation: 'image.crop', sourceIds, params } });
    sourceIds.reverse();
    params.crop.width = 100;
    expect(provenance).toEqual({
      kind: 'derived', operation: 'image.crop', sourceIds: ['second', 'first'], params: { crop: { width: 50 } },
    });
  });

  it('rejects path-shaped source IDs and oversized settings', () => {
    expect(() => safeMediaProvenance({ source: {
      kind: 'derived', operation: 'image.crop', sourceIds: ['../parent'], params: null,
    } })).toThrow('stable asset identifiers');
    expect(() => safeMediaProvenance({ source: {
      kind: 'derived', operation: 'image.crop', sourceIds: [], params: 'x'.repeat(16_384),
    } })).toThrow('bounded JSON');
  });
});
