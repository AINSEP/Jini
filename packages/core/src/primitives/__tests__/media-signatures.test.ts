import { expect, test } from 'vitest';
import { sniffBinaryMedia, type BinaryMediaMime } from '../index.js';

const bytes = (text: string) => Uint8Array.from(text, char => char.charCodeAt(0));
const ftyp = (major: string, ...compatible: string[]) =>
  Uint8Array.of(0, 0, 0, 16 + 4 * compatible.length, ...bytes('ftyp' + major + '\0\0\0\0' + compatible.join('')));
const ogg = (codec: string) =>
  Uint8Array.of(...bytes('OggS'), 0, 2, ...new Uint8Array(20), 1, codec.length, ...bytes(codec));
const ebml = (docType: string) =>
  Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 0x83 + docType.length, 0x42, 0x82, 0x80 + docType.length, ...bytes(docType));
const mpeg = Uint8Array.of(0xff, 0xfb, 0x90, 0);
const aac = Uint8Array.of(0xff, 0xf1, 0x50, 0x80);
const id3 = Uint8Array.of(...bytes('ID3'), 4, 0, 0, 0, 0, 0, 2, 0, 0);
const id3Footer = Uint8Array.of(...bytes('ID3'), 4, 0, 16, 0, 0, 0, 0, ...bytes('3DI'), 4, 0, 16, 0, 0, 0, 0);

test.each<[BinaryMediaMime, Uint8Array]>([
  ['image/png', bytes('\x89PNG\r\n\x1a\n')],
  ['image/jpeg', bytes('\xff\xd8\xff')],
  ['image/gif', bytes('GIF87a')],
  ['image/gif', bytes('GIF89a')],
  ['image/webp', bytes('RIFF\0\0\0\0WEBP')],
  ['image/avif', ftyp('avif')],
  ['image/avif', ftyp('isom', 'avis', 'M4A ')],
  ['image/heic', ftyp('heic', 'mif1')],
  ['image/heic', ftyp('mif1', 'heic')],
  ['image/tiff', bytes('II*\0')],
  ['image/tiff', bytes('MM\0*')],
  ['image/vnd.adobe.photoshop', bytes('8BPS\0\x01')],
  ['image/vnd.adobe.photoshop', bytes('8BPS\0\x02')],
  ['audio/wav', bytes('RIFF\0\0\0\0WAVE')],
  ['audio/wav', bytes('RF64\xff\xff\xff\xffWAVE')],
  ['audio/wav', bytes('RIFX\0\0\0\0WAVE')],
  ['audio/aiff', bytes('FORM\0\0\0\0AIFF')],
  ['audio/aiff', bytes('FORM\0\0\0\0AIFC')],
  ['audio/flac', bytes('fLaC')],
  ['audio/ogg', ogg('OpusHead')],
  ['audio/ogg', ogg('\x01vorbis')],
  ['audio/ogg', ogg('\x7fFLAC')],
  ['audio/mp4', ftyp('M4A ', 'mp42')],
  ['audio/mp4', ftyp('isom', 'mp41', 'M4B ')],
  ['audio/mp4', ftyp('M4P ')],
  ['audio/aac', aac],
  ['audio/aac', Uint8Array.of(...id3Footer, ...aac)],
  ['audio/mpeg', mpeg],
  ['audio/mpeg', Uint8Array.of(...id3, ...mpeg)],
  ['video/quicktime', ftyp('qt  ', 'M4A ')],
  ['video/mp4', ftyp('isom')],
  ['video/mp4', ftyp('mif1', 'iso2')],
  ['video/mp4', ftyp('mp41')],
  ['video/mp4', ftyp('mp42')],
  ['video/mp4', ftyp('avc1')],
  ['video/mp4', ftyp('iso5', 'iso5', 'iso6', 'dash')],
  ['video/mp4', ftyp('iso6', 'iso6', 'msdh')],
  ['video/mp4', ftyp('M4V ', 'M4V ', 'M4A ', 'mp42')],
  ['video/webm', ebml('webm')],
])('recognizes %s at the decisive byte and respects view offsets', (mime, fixture) => {
  const view = Uint8Array.of(8, ...fixture, 9).subarray(1, fixture.length + 1);
  expect(sniffBinaryMedia({ body: view })).toBe(mime);
  for (let size = 0; size < view.length; size++) {
    expect(sniffBinaryMedia({ body: view.subarray(0, size) }), 'prefix length ' + size).toBeUndefined();
  }
});

test('rejects unknown containers and malformed lengths or codec markers', () => {
  const corruptFtyp = ftyp('avif');
  corruptFtyp[3] = 12;
  const misalignedFtyp = Uint8Array.of(...ftyp('isom'), 0);
  misalignedFtyp[3] = 17;
  const shortLace = ogg('OpusHead');
  shortLace[27] = 2;
  const shortTable = ogg('OpusHead');
  shortTable[26] = 255;
  const continued = ogg('OpusHead');
  continued[5] = 1;
  const wrongVersion = ogg('OpusHead');
  wrongVersion[4] = 1;
  const badEbml = ebml('webm');
  badEbml[7] = 0xff;
  const duplicateDocType = Uint8Array.of(...bytes('\x1a\x45\xdf\xa3\x8e'), ...ebml('webm').subarray(5), ...ebml('webm').subarray(5));
  const badFooter = Uint8Array.of(...id3Footer, ...aac);
  badFooter[15] = 0;
  const badFooterTag = Uint8Array.of(...id3Footer, ...aac);
  badFooterTag[10] = 0;
  for (const body of [
    ftyp('mif1', 'msf1'), bytes('8BPS\0\x03'), bytes('II+\0'), corruptFtyp, misalignedFtyp, ogg('theora'), shortLace, shortTable, continued, wrongVersion,
    bytes('OggS' + '\0'.repeat(23)), ebml('matroska'), badEbml, duplicateDocType,
    Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 0x81, 0x40), Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3, 0x81, 0),
    id3, badFooter, badFooterTag, bytes('ID3\xff\0\0\0\0\0\0\xff\xfb\x90\0'),
    bytes('ID3\x04\xff\0\0\0\0\0\xff\xfb\x90\0'), bytes('ID3\x04\0\0\x80\0\0\0\xff\xfb\x90\0'),
    bytes('ID3\x04\0\0\0\x04\0\0\xff\xfb\x90\0'), bytes('ID3\x04\0\0\0\0\0\x04\xff\xfb\x90\0'),
    bytes('\xff\xe8\x90\0'), bytes('\xff\xfb\x00\0'), bytes('\xff\xfb\xf0\0'), bytes('\xff\xfb\x9c\0'),
    bytes('\xff\xf1\x7c\0'), bytes('<svg>'), bytes('FORM\0\0\0\0NONE'), bytes('TEST\0\0\0\0WAVE'),
  ]) {
    expect(sniffBinaryMedia({ body }), Array.from(body).join(',')).toBeUndefined();
  }
});

test('checks the last complete frame inside the 64 KiB window', () => {
  const end = 64 * 1024;
  const body = new Uint8Array(end + mpeg.length);
  body.set(bytes('ID3\x04\0\0'));
  for (const offset of [end - mpeg.length, end - mpeg.length + 1]) {
    const size = offset - 10;
    body.set([0, (size >> 14) & 127, (size >> 7) & 127, size & 127], 6);
    body.set(mpeg, offset);
    expect(sniffBinaryMedia({ body })).toBe(offset === end - mpeg.length ? 'audio/mpeg' : undefined);
  }
});

test('reads a WebM DocType after another header element and a multi-byte size', () => {
  const body = Uint8Array.of(
    ...bytes('\x1a\x45\xdf\xa3'), 0x40, 11,
    0x42, 0x86, 0x81, 1, // EBMLVersion
    ...ebml('webm').subarray(5),
  );
  expect(sniffBinaryMedia({ body })).toBe('video/webm');
});
