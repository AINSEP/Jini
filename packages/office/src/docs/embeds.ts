export type Embed = { kind: 'youtube' | 'twitch'; src: string; href: string };

const youtubeHosts: readonly string[] = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com', 'youtu.be'];

function httpsUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : undefined;
  } catch { return undefined; }
}

function youtube(url: URL): Embed | undefined {
  const [first, second] = url.pathname.split('/').filter(Boolean);
  let id = url.hostname === 'youtu.be' ? first : undefined;
  if (first === 'embed' || first === 'shorts' || first === 'live') id = second;
  if (first === 'watch') id = url.searchParams.get('v') ?? undefined;
  if (!id || !/^[\w-]{11}$/u.test(id)) return;
  const start = Number.parseInt(url.searchParams.get('start') ?? url.searchParams.get('t') ?? '', 10);
  return {
    kind: 'youtube',
    // The no-cookie host is the only one a saved document may load.
    src: `https://www.youtube-nocookie.com/embed/${id}${start > 0 ? `?start=${start}` : ''}`,
    href: `https://www.youtube.com/watch?v=${id}${start > 0 ? `&t=${start}` : ''}`,
  };
}

const twitchName = /^\w{1,64}$/u;

/** Twitch plays only inside a page it was told about, so a player address carries the host's domain as `parent`. */
function twitch(url: URL, parent: string | undefined): Embed | undefined {
  const [first, second, third] = url.pathname.split('/').filter(Boolean);
  let kind: 'video' | 'channel' | 'clip' | undefined;
  let id: string | null | undefined;
  if (url.hostname === 'player.twitch.tv') {
    kind = url.searchParams.has('video') ? 'video' : 'channel';
    id = url.searchParams.get(kind);
  } else if (url.hostname === 'clips.twitch.tv') {
    kind = 'clip';
    id = first === 'embed' ? url.searchParams.get('clip') : first;
  } else if (url.hostname === 'twitch.tv' || url.hostname === 'www.twitch.tv') {
    if (first === 'videos') [kind, id] = ['video', second];
    else if (second === 'clip') [kind, id] = ['clip', third];
    else [kind, id] = ['channel', first];
  }
  if (!kind || !id || !(kind === 'clip' ? /^[\w-]{1,128}$/u : twitchName).test(id)) return;
  const owner = url.searchParams.get('parent') ?? parent ?? 'localhost';
  if (!/^[a-z\d.-]{1,253}$/iu.test(owner)) return;
  const base = kind === 'clip' ? 'https://clips.twitch.tv/embed?clip=' : `https://player.twitch.tv/?${kind}=`;
  const href = kind === 'clip' ? `https://clips.twitch.tv/${id}` : `https://www.twitch.tv/${kind === 'video' ? 'videos/' : ''}${id}`;
  return { kind: 'twitch', src: `${base}${id}&parent=${owner}`, href };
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
