import { createHash } from 'node:crypto';
import type { VideoCollectionAnchor, VideoPlatformConfigView } from '../shared.ts';
import { isPlatformUrl } from './video-platforms.ts';

export type CollectionPage = {
  barrier?: string;
  cards?: Partial<VideoCollectionAnchor>[];
  title?: string;
  copyText?: string;
  author?: string;
  metrics?: string;
  media?: string[];
};

const pageHelpers = String.raw`
  const roots = [document.querySelector('wujie-app')?.shadowRoot, document].filter(Boolean);
  const visible = element => {
    if (!element) return false;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const all = selector => roots.flatMap(root => Array.from(root.querySelectorAll(selector))).filter(visible);
  const first = (parent, selector) => Array.from(parent.querySelectorAll(selector)).find(visible);
  const text = element => (element?.innerText || '').trim();
  const sample = (document.body?.innerText || '').slice(0, 600);
  const barrier = /\/(captcha|verify|security|sec_verify)(\/|$)/i.test(location.pathname) ||
    all('.captcha-container, #captcha, .red-captcha, [class*="captcha-modal"]').length ||
    /滑动验证|请完成安全验证|请完成下方验证|点选验证/.test(sample)
    ? '页面需要验证，请在平台网页中完成验证'
    : /\/(login|passport|signin|sso|auth)(\/|$)/i.test(location.pathname) ||
      all('.login-modal, .login-container, [class*="login-mask"], [class*="login-dialog"]').length ||
      (sample.length < 400 && /扫码登录|请先登录|登录后查看|验证码登录/.test(sample))
      ? '页面需要登录，请在平台网页中登录' : '';
  if (barrier) return { barrier };
  const authorSelector = '.author, .up-name, .username, .user-name, [data-e2e="video-author-name"], [class*="author-name"]';
  const metricSelector = '.like-wrapper, [class*="stat"], [class*="play-count"], [data-e2e="video-like-count"], [class*="like-count"]';
  const detailSelector = 'a[href*="/video/"], a[href*="/explore/"], a[href*="/search_result/"], a[href*="/discovery/item/"], a[href*="/note/"], a[href*="/watch"], a[href*="/shorts/"], a[href*="/feed/"], a[href*="/detail/"], a[href*="modal_id="]';
  const inFrame = element => {
    const rect = element.getBoundingClientRect();
    return rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
  };
`;

export const VIDEO_ANCHOR_SCRIPT = `(() => {
  ${pageHelpers}
  const cardSelector = 'article, section.note-item, [data-e2e="search-card-item"], .bili-video-card, [class*="video-item"], [class*="video-card"], [class*="result-item"], [class*="feed-item"]';
  const cards = [];
  const seen = new Set();
  for (const node of all(cardSelector + ', ' + detailSelector)) {
    const card = node.closest(cardSelector) || node;
    const link = node.matches(detailSelector) ? node : first(card, detailSelector) || first(card, 'a[href]');
    if (!link?.href || seen.has(link.href) || link.getAttribute('href')?.startsWith('#') ||
      /\\/(?:user|profile|author|login|signup)\\//i.test(link.pathname)) continue;
    const title = text(first(card, 'h1, h2, h3, .title, [class*="card-title"], [data-e2e="video-desc"]')) ||
      link.title || text(link) || card.querySelector('img')?.alt || text(card).split('\\n')[0];
    if (!title) continue;
    seen.add(link.href);
    cards.push({
      url: link.href.slice(0, 4096), title: title.slice(0, 160),
      description: text(first(card, '.desc, .description, [class*="video-desc"], p')).slice(0, 400),
      author: text(first(card, authorSelector)).slice(0, 80),
      metrics: text(first(card, metricSelector)).slice(0, 120)
    });
    if (cards.length >= 60) break;
  }
  if (all('video').some(inFrame) && (!cards.length || /\\/(video|explore|watch|shorts|detail|feed|search_result|discovery\\/item)\\/[^/]+|[?&](modal_id|v)=/.test(location.href))) {
    cards.unshift({ url: location.href, title: text(all('h1, .video-title, #detail-title')[0]) || document.title });
  }
  return { cards };
})()`;

const detailHelpers = `
  ${pageHelpers}
  const videos = all('video').filter(inFrame).filter(element =>
    !element.closest('aside, [class*="recommend-card"], .bili-video-card, section.note-item')
  ).sort((left, right) => right.clientWidth * right.clientHeight - left.clientWidth * left.clientHeight);
  const video = videos[0];
  const scope = video?.closest('article, [data-e2e="feed-active-video"], [role="dialog"], .note-container');
  const find = selector => (scope && first(scope, selector)) || all(selector).find(element => !element.closest('aside, [class*="recommend-card"]'));
  const copy = find('#detail-desc, #v_desc .desc-info-text, [data-e2e="video-desc"], .video-desc, .video-description, .note-content .desc, article .description, article p, main .description');
`;

export const VIDEO_DETAIL_READY = `(() => {
  ${detailHelpers}
  if (barrier) return true;
  const hasSource = video?.currentSrc || video?.src || video?.querySelector('source[src]');
  return Boolean(hasSource && text(copy)) || (performance.now() > 3000 && Boolean(hasSource || text(copy)));
})()`;

export const VIDEO_DETAIL_SCRIPT = `(() => {
  ${detailHelpers}
  if (barrier) return { barrier };
  const title = text(find('#detail-title, h1, .video-title, [data-e2e="video-title"]'));
  return {
    title: title.slice(0, 180),
    copyText: (text(copy) || text(find('main .desc, [class*="video-caption"]')) || text(scope)).slice(0, 12000),
    author: text(find(authorSelector)).slice(0, 80),
    metrics: text(find(metricSelector)).slice(0, 120),
    media: video ? [video.currentSrc, video.src, ...Array.from(video.querySelectorAll('source[src]'), source => source.src)].filter(Boolean).slice(0, 8) : []
  };
})()`;

export function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function canonicalWorkUrl(url: URL): string {
  for (const key of ['utm_source', 'utm_medium', 'spm_id_from', 'vd_source', 'xsec_source', 'xsec_token']) {
    url.searchParams.delete(key);
  }
  url.pathname = url.pathname.replace(/\/+$/, '');
  url.searchParams.sort();
  return url.href;
}

function workId(platform: string, url: URL): string {
  if (platform === 'douyin') return url.searchParams.get('modal_id') || url.pathname.match(/^\/video\/([\w-]+)/)?.[1] || '';
  if (platform === 'xiaohongshu') return url.pathname.match(/^\/(?:explore|search_result|discovery\/item)\/([\w-]+)/)?.[1] || '';
  if (platform === 'bilibili') return url.pathname.match(/^\/video\/([\w-]+)/)?.[1] || '';
  return '';
}

export function matchesSelectedWork(config: VideoPlatformConfigView, source: string, destination: string): boolean {
  if (!isPlatformUrl(config, source) || !isPlatformUrl(config, destination)) return false;
  const original = new URL(source);
  const final = new URL(destination);
  const expected = workId(config.id, original);
  if (expected) return expected === workId(config.id, final) && original.searchParams.get('p') === final.searchParams.get('p');
  return canonicalWorkUrl(original) === canonicalWorkUrl(final);
}

export function videoAnchors(config: VideoPlatformConfigView, page: CollectionPage): VideoCollectionAnchor[] {
  if (page?.barrier) throw new Error(cleanText(page.barrier, 120));
  const results = new Map<string, VideoCollectionAnchor>();
  for (const card of Array.isArray(page?.cards) ? page.cards.slice(0, 60) : []) {
    const title = cleanText(card?.title, 160);
    const url = cleanText(card?.url, 4096);
    if (!title || !isPlatformUrl(config, url)) continue;
    const id = createHash('sha256').update(`${config.id}\n${canonicalWorkUrl(new URL(url))}`).digest('hex');
    if (results.has(id)) continue;
    results.set(id, {
      id, platform: config.id, platformLabel: config.label, url, title,
      description: cleanText(card.description, 400),
      author: cleanText(card.author, 80), metrics: cleanText(card.metrics, 120)
    });
  }
  return [...results.values()];
}
