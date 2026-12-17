import type { CollectionPage } from './video-collection-dom.ts';
import { pageBarrier } from './video-search.ts';

// These functions also run in the isolated collection world. Pass helpers explicitly.
export function isXPage(value: string): boolean {
  return /^https:\/\/(?:www\.)?x\.com\//i.test(value);
}

export function xPostUrl(value: string): string {
  const match = value.match(/^https:\/\/(?:www\.)?x\.com\/(\w+|i\/web)\/status\/(\d{1,20})(?:\/video\/1)?\/?(?:[?#].*)?$/i);
  return match ? `https://x.com/${match[1]}/status/${match[2]}` : '';
}

export function xVideoPosts(root: ParentNode, normalize: typeof xPostUrl) {
  const posts = [];
  for (const article of root.querySelectorAll<HTMLElement>('article[data-testid="tweet"], article[role="article"]')) {
    if (article.closest('aside, nav, [hidden], [inert], [aria-hidden="true"]')) continue;
    // Quoted posts have their own link and player. Never attribute them to the author quoting them.
    const own = (element: Element) => element.closest('article') === article &&
      !element.closest('[role="link"]:not(a), [data-testid="quoteTweet"]');
    const players = Array.from(article.querySelectorAll<HTMLElement>('[data-testid="videoPlayer"], [data-testid="videoComponent"], video'))
      .filter(own);
    const surface = players[0];
    if (!surface || players.some(element => !surface.contains(element))) continue;
    const videos = players.filter(element => element instanceof HTMLVideoElement);
    if (videos.length > 1) continue;
    const urls = new Set<string>();
    for (const link of article.querySelectorAll<HTMLAnchorElement>('a[href*="/status/"]')) {
      if (!own(link) || link.closest('[data-testid="tweetText"]')) continue;
      if (!link.querySelector('time') && !link.contains(surface) && !surface.contains(link)) continue;
      const url = normalize(link.href);
      if (url) urls.add(url);
    }
    if (urls.size !== 1) continue;
    const [url] = urls;
    const text = (selector: string) => Array.from(article.querySelectorAll<HTMLElement>(selector)).find(own)?.innerText.trim() || '';
    const description = text('[data-testid="tweetText"]');
    const author = text('[data-testid="User-Name"]').split('\n')[0];
    posts.push({ surface, video: videos[0], url, description, author, title: description || `${author || 'X'} 视频 ${url.split('/').pop()}` });
  }
  return posts;
}

function readXPost(target: string, normalize: typeof xPostUrl, posts: typeof xVideoPosts, check: typeof pageBarrier): CollectionPage {
  const visible = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  const barrier = check([document], visible);
  if (barrier) return { barrier };
  const post = posts(document, normalize).find(item => item.url === target && visible(item.surface));
  if (!post) return {};
  const { surface, video, title, author, description } = post;
  const data = { postUrl: target, title: title.slice(0, 180), author: author.slice(0, 80), copyText: description.slice(0, 12000) };
  if (!video) return data;
  if (video.mediaKeys || video.matches('[controlslist~="nodownload" i]')) {
    return { ...data, mediaError: '作品限制保存，已停止抓取视频' };
  }
  const poster = video.poster || surface.querySelector<HTMLImageElement>('img[src*="_video_thumb/"]')?.src || '';
  const match = poster.match(/^https:\/\/pbs\.twimg\.com\/(ext_tw_video|amplify_video)_thumb\/(\d+)\//);
  const prefix = match ? `https://video.twimg.com/${match[1]}/${match[2]}/` : '';
  const media = new Set<string>();
  for (const src of [video.currentSrc, video.src, ...Array.from(video.querySelectorAll('source'), item => item.src)]) {
    if (src.startsWith(prefix || 'https://video.twimg.com/') || src.startsWith(`blob:${location.origin}/`)) media.add(src);
  }
  // A MediaSource blob is not a file. Match the poster ID and exclude individual track playlists and chunks.
  if (prefix && video.currentSrc.startsWith('blob:')) {
    for (const { name } of performance.getEntriesByType('resource')) {
      if (!name.startsWith(prefix)) continue;
      const file = name.slice(prefix.length).split('?')[0];
      if (/^(?:pu\/)?pl\/[\w-]+\.m3u8$/i.test(file) || /^(?:pu\/)?vid\/(?:avc1\/)?\d+x\d+\/[\w-]+\.mp4$/i.test(file)) media.add(name);
    }
  }
  const sources = [...media];
  const direct = sources.filter(url => url.startsWith('https:'));
  return { ...data, media: (direct.length ? direct : sources).slice(0, 8) };
}

export function xDetailScripts(target: string) {
  const script = `((${isXPage.toString()})(location.href)
    ? (${readXPost.toString()})(${JSON.stringify(target)}, ${xPostUrl.toString()}, ${xVideoPosts.toString()}, ${pageBarrier.toString()})
    : {})`;
  const ready = `(() => {
    const data = ${script};
    return Boolean(data.barrier || data.mediaError || data.media?.some(url => url.startsWith('https:')));
  })()`;
  return { script, ready };
}
