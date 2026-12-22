import { createHash } from 'node:crypto';
import type { VideoCollectionAnchor, VideoPlatformConfigView } from '../shared.ts';
import { isPlatformUrl, selectionKey, workKey } from './video-work-url.ts';
import { pageBarrier } from './video-search.ts';

export type PlayerMedia = { urls: string[]; seconds: number; width: number; height: number };

export const PLAYER_CDNS = new Map([
  ['douyin', ['douyinvod.com', 'zjcdn.com']],
  ['xiaohongshu', ['xhscdn.com']],
  ['bilibili', ['bilivideo.cn', 'bilivideo.com', 'upos-hz-mirrorakam.akamaized.net']]
]);

export type CollectionPage = {
  playerKey?: string;
  postUrl?: string;
  barrier?: string;
  noteType?: 'image' | 'video';
  mediaError?: string;
  title?: string;
  copyText?: string;
  author?: string;
  metrics?: string;
  media?: string[];
  playerMedia?: PlayerMedia;
  playerPending?: boolean;
  /** 播放器时长，用来核对网络层捕获的点播清单。 */
  seconds?: number;
  manifests?: string[];
};

function readDetail(check: typeof pageBarrier, identify: typeof workKey, platform: string, checkNote: boolean, playerCdns: string[], custom: boolean): CollectionPage {
  const bili = platform === 'bilibili';
  const xhs = platform === 'xiaohongshu';
  const dynamicPlayer = playerCdns.length > 0;
  const roots: ParentNode[] = [document];
  for (const app of document.querySelectorAll('wujie-app')) if (app.shadowRoot) roots.unshift(app.shadowRoot);
  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' &&
      !element.closest('[hidden], [inert], [aria-hidden="true"]');
  };
  const barrier = check(roots, visible);
  if (barrier) return { barrier };
  const excluded = 'aside, nav, [class*="recommend-card"], .bili-video-card, .note-item, .note-card, [data-e2e="search-card-item"], [class*="related-list"], [class*="comment-list"]';
  const all = <ElementType extends HTMLElement>(selector: string) => roots.flatMap(root =>
    Array.from(root.querySelectorAll<ElementType>(selector)).filter(element => visible(element) && !element.closest(excluded)));
  const inFrame = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
  };
  const active = all(platform === 'xiaohongshu'
    ? '[data-e2e="feed-active-video"], [role="dialog"], .note-container, [class*="note-detail" i], [class*="note-view" i]'
    : '[data-e2e="feed-active-video"], [role="dialog"], .note-container').find(element =>
    inFrame(element) && element.querySelector('video'));
  if (platform === 'douyin' && /^\/search(?:\/|$)/.test(location.pathname) && !active) return { media: [] };
  const players = all<HTMLVideoElement>('video');
  if (custom && players.length > 1) return { mediaError: '详情页有多个视频，请打开原作后手动选片' };
  const videos = players.filter(element => custom || inFrame(element)).filter(element => !active || active.contains(element))
    .filter(element => {
      if (!dynamicPlayer) return true;
      const rect = element.getBoundingClientRect();
      return rect.width >= 64 && rect.height >= 64 && !element.closest('header, [data-e2e="header-ui"]');
    })
    .sort((left, right) => right.clientWidth * right.clientHeight - left.clientWidth * left.clientHeight);
  const video = platform === 'douyin'
    ? videos.find(element => element.closest('[data-e2e="player-container"], xg-video-container')) || videos[0]
    : videos[0];
  let confirmedPlayer = false;
  if (platform === 'douyin') {
    const player = video?.closest('[data-e2e="player-container"], [data-aweme-id], [data-video-id]');
    for (const container of [active, player]) {
      const id = container?.getAttribute('data-aweme-id') || container?.getAttribute('data-video-id') ||
        container?.className?.match(/(?:^|\s)video_(\d+)(?:\s|$)/)?.[1];
      if (!id || !/^\d+$/.test(id)) continue;
      if (identify(platform, `https://www.douyin.com/video/${id}`) !== identify(platform, location.href)) {
        return { media: [], mediaError: '播放器与所选作品不一致，请重新打开原作' };
      }
      if (container === player && location.pathname.replace(/\/$/, '') === `/video/${id}`) confirmedPlayer = true;
    }
  } else if (xhs || bili) {
    if (bili && !/(^|\.)bilibili\.com$/.test(location.hostname)) return { media: [] };
    if (!identify(platform, location.href, true)) return { media: [] };
    confirmedPlayer = videos.length === 1;
    if (xhs && checkNote) {
      if (confirmedPlayer) return { noteType: 'video' };
      const gallery = all('.note-container .swiper-wrapper img, .note-container .image-container img, [class*="note-detail"] .swiper-slide img');
      if (!video && gallery.some(inFrame) && performance.now() > 1200) return { noteType: 'image' };
      return {};
    }
  }
  const scope = active || video?.closest('article');
  const text = (selector: string) => {
    const matches = all(selector);
    const target = scope ? matches.find(element => scope.contains(element)) ||
      matches.find(element => !element.closest('article, [role="dialog"], .note-container, [data-e2e="feed-active-video"]')) : matches[0];
    return target?.innerText?.trim() || '';
  };
  const absolute = (value: unknown): string => {
    if (typeof value !== 'string' || !value.trim() || value.length > 8192) return '';
    try { return new URL(value, document.baseURI).href; } catch { return ''; }
  };
  const sameWork = (value: unknown, allowSeries = false) => {
    const url = absolute(value);
    if (!url) return false;
    const target = new URL(url);
    const current = new URL(location.href);
    if (allowSeries && !target.searchParams.has('p')) current.searchParams.delete('p');
    return target.hostname === location.hostname && identify(platform, url) === identify(platform, current.href);
  };
  const meta = (name: string) => document.head?.querySelector<HTMLMetaElement>(
    `meta[property="${name}"], meta[name="${name}"]`)?.content.trim() || '';
  const pageUrl = meta('og:url') || document.head?.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href;
  const metadataAllowed = (!pageUrl || sameWork(pageUrl)) && !/^\/search(?:\/|$)/.test(location.pathname);
  const structured: Record<string, unknown>[] = [];
  if (metadataAllowed) {
    for (const element of Array.from(document.querySelectorAll('script[type="application/ld+json"]')).slice(0, 12)) {
      const raw = element.textContent || '';
      if (!raw || raw.length > 256_000 || element.closest(excluded)) continue;
      try {
        const parsed = JSON.parse(raw);
        const nodes = Array.isArray(parsed) ? parsed : [parsed, ...(Array.isArray(parsed?.['@graph']) ? parsed['@graph'] : [])];
        for (const node of nodes.slice(0, 64)) {
          for (const entry of [node, node?.video, node?.mainEntity]) {
            if (entry?.['@type'] === 'VideoObject' && (!entry.url || sameWork(entry.url))) structured.push(entry);
          }
        }
      } catch {}
    }
  }
  const description = structured.find(entry => sameWork(entry.url)) || (structured.length === 1 ? structured[0] : undefined);
  const mediaError = video?.mediaKeys || video?.matches('[controlslist~="nodownload" i]') ? '作品限制保存，已停止抓取视频' : '';
  const localBlob = video?.currentSrc?.startsWith(`blob:${location.origin}/`);
  const sources = new Set<string>();
  const add = (value: unknown) => {
    const url = absolute(value);
    if (url && url !== location.href && /^(https:|blob:)/.test(url) && sources.size < 8) sources.add(url);
  };
  if (!mediaError) {
    if (video) {
      add(video.currentSrc);
      for (const source of [video, ...video.querySelectorAll('source')]) {
        for (const attr of ['src', 'data-src', 'data-video-src', 'data-hls-src']) add(source.getAttribute(attr));
      }
    }
    if (metadataAllowed && !(bili && localBlob)) {
      add(description?.contentUrl);
      if (platform === 'xiaohongshu') {
        for (const entry of structured) if (sameWork(entry.url)) add(entry.contentUrl);
      }
      for (const name of ['og:video:secure_url', 'og:video:url', 'og:video', 'twitter:player:stream']) add(meta(name));
    }
  }
  let playerMedia: PlayerMedia | undefined;
  const blobPlayer = localBlob && confirmedPlayer && videos.length === 1 && !mediaError &&
    (xhs || sources.size === 1) && (metadataAllowed || (bili && sameWork(pageUrl, true)));
  if (blobPlayer && video.readyState >= 2 &&
      Number.isFinite(video.duration) && video.duration > 0 && video.videoWidth && video.videoHeight) {
    // 同一轨道会从多个镜像、带不同签名重复加载，按文件归并。
    const tracks = new Map<string, string>();
    type Entry = Pick<PerformanceResourceTiming, 'name' | 'initiatorType' | 'responseStatus'> & { contentType?: string };
    // 网络层的记录更全，放在后面覆盖页面自己的记录。
    const entries: Entry[] = [...performance.getEntriesByType('resource') as PerformanceResourceTiming[],
      ...(globalThis as { networkMedia?: Entry[] }).networkMedia ?? []];
    for (const resource of entries) {
      if (!['fetch', 'xmlhttprequest'].includes(resource.initiatorType) && !((xhs || bili) && resource.initiatorType === 'video')) continue;
      if (![0, 200, 206].includes(resource.responseStatus)) continue;
      const url = absolute(resource.name);
      if (!url.startsWith('https:')) continue;
      const { hostname, pathname } = new URL(url);
      if (!playerCdns.some(domain => hostname === domain || hostname.endsWith(`.${domain}`))) continue;
      if (bili && !/\.m4s$/i.test(pathname)) continue;
      if (xhs && (!/video/i.test(hostname) || /\.(?:avif|gif|jpe?g|png|webp)(?:[?#]|$)/i.test(url))) continue;
      const type = resource.contentType?.split(';')[0].trim() || '';
      if (!/^(video|audio)\/mp4$/i.test(type) && !((xhs || bili || pathname.includes('/video/tos/')) && (!type || type === 'application/octet-stream'))) continue;
      const file = bili ? pathname.split('/').pop()! : pathname.replace(/^\/[\da-f]{32}\/[\da-f]+(?=\/video\/)/i, '');
      if (resource.responseStatus === 0 && tracks.has(file)) continue;
      tracks.delete(file);
      tracks.set(file, url);
    }
    let urls = [...tracks.values()];
    if (bili) {
      // 文件名为「分集编号-序号-清晰度」，302xx 是声音。切换清晰度后取最近加载的画面；混入其他作品时不猜。
      const files = [...tracks.keys()].reverse();
      const picture = files.find(file => !/-302\d\d\.m4s$/i.test(file));
      const sound = files.find(file => /-302\d\d\.m4s$/i.test(file));
      const single = new Set(files.map(file => file.split('-')[0])).size === 1;
      urls = single && picture && sound ? [tracks.get(picture)!, tracks.get(sound)!] : [];
    }
    if (urls.length === 2 || (xhs && urls.length === 1)) {
      playerMedia = { urls, seconds: video.duration, width: video.videoWidth, height: video.videoHeight };
    }
  }
  const title = text('#detail-title, h1, .video-title, [data-e2e="video-title"]') ||
    (typeof description?.name === 'string' ? description.name : '') || (metadataAllowed ? meta('og:title') : '');
  const copy = text('#detail-desc, #v_desc .desc-info-text, [data-e2e="video-desc"], .video-desc, .video-description, .note-content .desc, [class*="video-caption"], article .description, main .description, #description-inline-expander, .feed-desc') ||
    (typeof description?.description === 'string' ? description.description : '') ||
    (metadataAllowed && sources.size ? meta('og:description') : '') || (platform === 'douyin' ? '' : text('article p, main .desc'));
  return {
    title: title.slice(0, platform === 'douyin' ? 12000 : 180),
    copyText: copy.slice(0, 12000),
    author: text('.author, .up-name, .username, .user-name, [data-e2e="video-author-name"], [class*="author-name"]').slice(0, 80),
    metrics: text('.like-wrapper, [class*="stat"], [class*="play-count"], [data-e2e="video-like-count"], [class*="like-count"]').slice(0, 120),
    mediaError,
    playerMedia,
    seconds: video && Number.isFinite(video.duration) ? video.duration : 0,
    playerPending: dynamicPlayer && (!video || (video.readyState === 0 && video.preload !== 'none') ||
      (blobPlayer && !playerMedia)),
    media: [...sources]
  };
}

export function videoDetailScripts(platform: string, checkNote = false, custom = false) {
  const cdns = PLAYER_CDNS.get(platform) ?? [];
  const script = `(${readDetail.toString()})(${pageBarrier.toString()}, ${workKey.toString()}, ${JSON.stringify(platform)}, ${checkNote}, ${JSON.stringify(cdns)}, ${custom})`;
  const ready = `(() => {
    const data = ${script};
    if (data.barrier || data.mediaError || data.noteType) return true;
    if (data.playerPending || !data.media?.length) return false;
    if (data.playerMedia) return true;
    return performance.now() > 4000 || Boolean(data.copyText && data.media.some(url => url.startsWith('https:')));
  })()`;
  return { script, ready };
}

export function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function douyinTitleText(value: unknown): string {
  const title = cleanText(value, 12000);
  return /^(?:抖音(?:短视频|精选)?(?:官网)?|(?:抖音视频|作品)\s*\d*|发现更多精彩视频\s*-\s*抖音搜索)$/.test(title) ? '' : title;
}

export function matchesSelectedWork(config: VideoPlatformConfigView, source: string, destination: string): boolean {
  if (!isPlatformUrl(config, source) || !isPlatformUrl(config, destination)) return false;
  return workKey(config.id, source) === workKey(config.id, destination);
}

export function videoAnchor(config: VideoPlatformConfigView, card: Partial<VideoCollectionAnchor>): VideoCollectionAnchor | null {
  const title = cleanText(card?.title, 160);
  const url = cleanText(card?.url, 4096);
  if (!title || url !== card?.url || !isPlatformUrl(config, url)) return null;
  const playerKey = card.playerKey;
  if (playerKey !== undefined && (config.builtin || typeof playerKey !== 'string' || !/^[a-f0-9]{14}$/.test(playerKey))) return null;
  const id = createHash('sha256').update(`${config.id}\n${selectionKey(config.id, url, playerKey)}`).digest('hex');
  return {
    ...(playerKey && { playerKey }),
    id, platform: config.id, platformLabel: config.label, url, title,
    description: cleanText(card.description, 400),
    author: cleanText(card.author, 80), metrics: cleanText(card.metrics, 120)
  };
}
