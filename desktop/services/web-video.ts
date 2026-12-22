import { contentHash } from './video-production.ts';
import { pageBarrier } from './video-search.ts';
import type { CollectionPage } from './video-collection-dom.ts';

// 选片与详情读取运行在不同的隔离环境，两个入口都用同一段函数核对播放器。
function playerSources(video: HTMLVideoElement) {
  const sources = new Set<string>();
  const add = (raw: string | null) => {
    if (!raw?.trim() || raw.length > 8192) return;
    try {
      const src = new URL(raw, document.baseURI);
      if (src.href !== location.href && !src.username && !src.password &&
          (src.protocol === 'https:' || src.href.startsWith(`blob:${location.origin}/`))) sources.add(src.href);
    } catch { /* 忽略尚未填充的播放器模板地址 */ }
  };
  add(video.currentSrc);
  for (const element of [video, ...video.querySelectorAll('source')]) {
    for (const attr of ['src', 'data-src', 'data-video-src', 'data-hls-src']) add(element.getAttribute(attr));
  }
  return [...sources].slice(0, 8);
}

function webPlayers(hash: typeof contentHash, sources: typeof playerSources) {
  const videos = Array.from(document.querySelectorAll('video'));
  const entries = videos.map(video => ({ video, media: sources(video) }));
  const counts = new Map<string, number>();
  for (const { media } of entries) {
    for (const url of media) counts.set(url, (counts.get(url) ?? 0) + 1);
  }
  // 共享同一预览的卡片需要先播放或打开详情，不能按出现顺序猜测归属。
  return entries.flatMap(({ video, media }, index) => {
    if (!media.length || counts.get(media[0]) !== 1) return [];
    return [{ video, index, single: videos.length === 1, playerKey: hash(JSON.stringify(media)),
      media: media.filter(url => counts.get(url) === 1) }];
  });
}

function playerInfo(entry: ReturnType<typeof webPlayers>[number]) {
  const { video, playerKey, single, media, index } = entry;
  const container = video.closest('article, figure, li, [role="listitem"], [data-video-id], .video-card, .video-item, section');
  const scope = container?.querySelectorAll('video').length === 1 ? container : single ? document : null;
  const text = (selector: string) => scope?.querySelector<HTMLElement>(selector)?.innerText?.trim() || '';
  const heading = text('h1,h2,h3,.title,.video-title,[itemprop="name"],figcaption');
  const title = video.title || video.getAttribute('aria-label') || heading ||
    (single ? document.title : `${document.title || '网页'} · 视频 ${index + 1}`) || '网页视频';
  const copyText = text('[itemprop="description"],.video-description,.description,.desc,figcaption,p') ||
    (single ? document.querySelector<HTMLMetaElement>('meta[property="og:description"],meta[name="description"]')?.content : '');
  const author = text('[itemprop="author"],.author,.username,.user-name,[rel="author"]') ||
    (single ? document.querySelector<HTMLMetaElement>('meta[name="author"]')?.content : '');
  const mediaError = video.mediaKeys || video.matches('[controlslist~="nodownload" i]') ? '作品限制保存，已停止抓取视频' : '';
  return {
    playerKey, title: title.slice(0, 160), author: author?.slice(0, 80), copyText: copyText?.slice(0, 12000),
    mediaError, media: mediaError ? [] : media, seconds: Number.isFinite(video.duration) ? video.duration : 0
  };
}

export function playerCards(accept: (video: HTMLVideoElement) => boolean) {
  // 只把来源指纹交给选片列表，临时播放地址不写入采集历史。
  return webPlayers(contentHash, playerSources).filter(entry => accept(entry.video)).map(entry => {
    const data = playerInfo(entry);
    return {
      surface: entry.video, url: location.href, playerKey: data.playerKey, title: data.title,
      author: data.author, description: data.copyText?.slice(0, 400)
    };
  });
}

function readPlayer(key: string, entries: ReturnType<typeof webPlayers>, read: typeof playerInfo, check: typeof pageBarrier): CollectionPage {
  const visible = (element: Element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden' &&
    !element.closest('[hidden],[inert],[aria-hidden="true"]');
  const barrier = check([document], visible);
  if (barrier) return { barrier };
  const selected = entries.find(entry => entry.playerKey === key && visible(entry.video));
  return selected ? read(selected) : { playerPending: true };
}

export function webPlayerScripts(key: string) {
  const entries = `(${webPlayers.toString()})(${contentHash.toString()}, ${playerSources.toString()})`;
  const script = `(${readPlayer.toString()})(${JSON.stringify(key)}, ${entries}, ${playerInfo.toString()}, ${pageBarrier.toString()})`;
  return { script, ready: `!(${script}).playerPending` };
}
