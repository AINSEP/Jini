import { defineComponent } from '@openuidev/react-lang';
import { z } from 'zod/v4';

function youtubeId(value: string) {
  const url = URL.parse(value);
  if (url?.protocol !== 'https:') return undefined;
  if (url.username || url.password || url.port) return undefined;
  if (url.hostname === 'youtu.be') return url.pathname.slice(1);
  if (!['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)) return undefined;
  if (url.pathname === '/watch') return url.searchParams.get('v');
  return /^\/shorts\/([\w-]+)\/?$/u.exec(url.pathname)?.[1];
}

const youtube = defineComponent({
  name: 'YouTube',
  description: 'YouTube watch, shorts or youtu.be link and player title',
  props: z.object({ url: z.string(), title: z.string() }),
  component: ({ props }) => {
    const id = youtubeId(props.url);
    if (!id || !/^[\w-]{11}$/u.test(id)) return <>Invalid YouTube link.</>;
    return <iframe className="jini-screen-player" title={props.title?.trim() || 'YouTube video'}
      sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
      // YouTube answers error 153 when it gets no referrer, for example under a no-referrer page policy.
      referrerPolicy="strict-origin-when-cross-origin" allow="fullscreen; picture-in-picture" allowFullScreen
      src={'https://www.youtube-nocookie.com/embed/' + id} />;
  },
});

const video = defineComponent({
  name: 'Video',
  description: 'Video file from HTTPS or host media',
  props: z.object({ src: z.string() }),
  component: ({ props }) => props.src ? <video className="jini-screen-player" controls src={props.src} /> : <>Video blocked.</>,
});

export const players = [youtube, video];
