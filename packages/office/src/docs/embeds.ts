export type Embed = { kind: 'youtube' | 'twitch'; src: string; href: string };

const youtubeHosts: readonly string[] = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com', 'youtu.be'];

function httpsUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : undefined;
  } catch { return undefined; }
}

function youtubeId(url: URL) {
  const [first, second] = url.pathname.split('/').filter(Boolean);
  if (first === 'embed' || first === 'shorts' || first === 'live') return second;
  if (first === 'watch') return url.searchParams.get('v') ?? undefined;
  return url.hostname === 'youtu.be' ? first : undefined;
}

function youtube(url: URL): Embed | undefined {
  const id = youtubeId(url);
  if (!id || !/^[\w-]{11}$/u.test(id)) return;
  const start = Number.parseInt(url.searchParams.get('start') ?? url.searchParams.get('t') ?? '', 10);
  const from = start > 0 ? start : 0;
  return {
    kind: 'youtube',
    // The no-cookie host is the only one a saved document may load.
    src: `https://www.youtube-nocookie.com/embed/${id}${from ? `?start=${from}` : ''}`,
    href: `https://www.youtube.com/watch?v=${id}${from ? `&t=${from}` : ''}`,
  };
}

type TwitchKind = 'video' | 'channel' | 'clip';
type TwitchTarget = [TwitchKind, string | null | undefined];

function twitchPage(url: URL): TwitchTarget | undefined {
  const [first, second, third] = url.pathname.split('/').filter(Boolean);
  if (first === 'videos') return ['video', second];
  return second === 'clip' ? ['clip', third] : ['channel', first];
}

const twitchHosts: Readonly<Record<string, (url: URL) => TwitchTarget | undefined>> = {
  'player.twitch.tv': (url) => {
    const kind = url.searchParams.has('video') ? 'video' : 'channel';
    return [kind, url.searchParams.get(kind)];
  },
  'clips.twitch.tv': (url) => {
    const first = url.pathname.split('/').filter(Boolean)[0];
    return ['clip', first === 'embed' ? url.searchParams.get('clip') : first];
  },
  'twitch.tv': twitchPage,
  'www.twitch.tv': twitchPage,
};

const twitchIds: Readonly<Record<TwitchKind, RegExp>> = { video: /^\w{1,64}$/u, channel: /^\w{1,64}$/u, clip: /^[\w-]{1,128}$/u };

function twitchAddresses(kind: TwitchKind, id: string, owner: string) {
  if (kind === 'clip') return { src: `https://clips.twitch.tv/embed?clip=${id}&parent=${owner}`, href: `https://clips.twitch.tv/${id}` };
  const path = kind === 'video' ? `videos/${id}` : id;
  return { src: `https://player.twitch.tv/?${kind}=${id}&parent=${owner}`, href: `https://www.twitch.tv/${path}` };
}

/** Twitch plays only inside a page it was told about, so a player address carries the host's domain as `parent`. */
function twitch(url: URL, parent = 'localhost'): Embed | undefined {
  const [kind, id] = (Object.hasOwn(twitchHosts, url.hostname) ? twitchHosts[url.hostname]!(url) : undefined) ?? [];
  if (!kind || !id || !twitchIds[kind].test(id)) return;
  const owner = url.searchParams.get('parent') ?? parent;
  if (!/^[a-z\d.-]{1,253}$/iu.test(owner)) return;
  return { kind: 'twitch', ...twitchAddresses(kind, id, owner) };
}

/** The only videos a document may embed. Any other address is refused. */
export function allowedEmbed(value: string | null | undefined, parent?: string): Embed | undefined {
  const url = value ? httpsUrl(value) : undefined;
  if (!url) return;
  if (youtubeHosts.includes(url.hostname)) return youtube(url);
  return twitch(url, parent);
}

export function allowedAudio(value: string | null | undefined): string | undefined {
  return value ? httpsUrl(value)?.href : undefined;
}
