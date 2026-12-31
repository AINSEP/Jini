import type { ServerResponse } from 'node:http';

export type AssetEncoding = 'br' | 'gzip';
export function encodingPreferences(header: string) {
  const choices = new Map(header.split(',').map((entry) => {
    const [coding = '', ...parameters] = entry.trim().toLowerCase().split(';');
    const quality = parameters.find((parameter) => /^\s*q=/u.test(parameter));
    const value = quality === undefined ? '1' : quality.trim().slice(2).trim();
    return [coding.trim(), /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/u.test(value) ? Number(value) : 0] as const;
  }));
  return {
    identity: choices.get('identity') ?? (choices.get('*') === 0 ? 0 : undefined),
    quality: (encoding: AssetEncoding) => choices.get(encoding) ?? choices.get('*') ?? 0,
  };
}

export function preferredAssetEncodings({ identity, quality }: ReturnType<typeof encodingPreferences>): AssetEncoding[] {
  const candidates: AssetEncoding[] = ['br', 'gzip'];
  const minimum = identity ?? 0;
  return candidates.filter((encoding) => {
    const value = quality(encoding);
    return value !== 0 && value >= minimum;
  }).sort((a, b) => quality(b) - quality(a));
}


export function varyAcceptEncoding(response: ServerResponse): string {
  const vary = String(response.getHeader('vary') ?? '');
  if (vary.split(',').some(value => ['*', 'accept-encoding'].includes(value.trim().toLowerCase()))) return vary;
  return vary ? `${vary}, Accept-Encoding` : 'Accept-Encoding';
}
