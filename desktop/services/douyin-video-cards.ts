import { douyinVideoId } from './video-work-url.ts';

const videoIds = ['data-aweme-id', 'data-video-id', 'data-modal-id', 'data-awemeid', 'data-videoid', 'data-e2e-aweme-id', 'data-e2e-video-id'];
const cardIds = ['id', 'data-id', 'data-item-id', 'data-itemid', 'data-vid', 'data-e2e-vid'];
const linkAttributes = ['href', 'data-href', 'data-url'];
export const douyinCardAttributes = [...videoIds, ...cardIds, ...linkAttributes, 'data-e2e', 'src', 'poster'];

const listItem = 'li, article, [role="listitem"]';
const cardSelector = [
  '[data-e2e="search-card-item"]', '[data-e2e="search-video-card"]', '[data-e2e="search-result-card"]',
  '[data-e2e="search-result-item"]', '[data-e2e*="search"][data-e2e*="card"]',
  '[class*="search-card" i]', '[class*="search-result-card" i]', '[class*="video-card" i]',
  '.video-card', '.video-list-item'
].join(',');
const videoMarker = [
  '[data-e2e="search-result-video"]', '[data-e2e="video-desc"]', '[data-e2e="video-duration"]',
  '[data-e2e="search-card-title"]', 'video'
].join(',');
const cover = 'img, [style*="background-image"]';
const videoIdentity = [
  ...videoIds.map(name => `[${name}]`),
  ...linkAttributes.flatMap(name => [`[${name}*="/video/"]`, `[${name}*="modal_id="]`])
].join(',');
const duration = /^(?:([\d,.]+[万亿wW]?)\s*)?(?:\d{1,2}:)?\d{2}:[0-5]\d$/;
const count = /^[\d,.]+(?:万|亿|[wW])?$/;

function cardId(element: HTMLElement): string {
  for (const name of cardIds) {
    const id = element.getAttribute(name)?.match(/^(?:(?:aweme|video|item|search[-_]card[-_]item|waterfall[-_]item)[_-])?(\d{15,20})$/i)?.[1];
    if (id) return id;
  }
  return '';
}

export function douyinCardId(card: HTMLElement, marker: HTMLElement | null): string {
  const ids = new Set<string>();
  for (const element of [card, ...card.querySelectorAll(videoIdentity)]) {
    for (const name of linkAttributes) {
      const value = element.getAttribute(name);
      const id = value && douyinVideoId(value, document.baseURI);
      if (id) ids.add(id);
    }
    for (const name of videoIds) {
      const id = element.getAttribute(name);
      if (id && /^\d{1,20}$/.test(id)) ids.add(id);
    }
  }
  if (ids.size) return ids.size === 1 ? [...ids][0] : '';
  for (let node = marker; node; node = node.parentElement) {
    const id = cardId(node);
    if (id) return id;
    if (node === card) break;
  }
  return '';
}

function searchSurface(seed: HTMLElement, allowed: (element: HTMLElement) => boolean): HTMLElement | null {
  const card = seed.closest<HTMLElement>(listItem) || seed.closest<HTMLElement>(cardSelector);
  if (card && card.getBoundingClientRect().height) return card;
  const identity = seed.matches(videoIdentity);
  if (!identity && seed.matches(cover) && !allowed(seed)) return null;
  let fallback: HTMLElement | null = null;
  for (let node: HTMLElement | null = seed; node && node !== document.body; node = node.parentElement) {
    if (node.matches('main, ul, [role="list"]')) break;
    if (!allowed(node)) continue;
    if (identity || cardId(node) || node.matches(videoIdentity)) return node;
    if (node.matches(videoMarker)) fallback = node;
    const lines = node.innerText.split('\n').map(line => line.trim());
    const times = lines.filter(line => duration.test(line));
    if (times.length > 1) break;
    if (times.length) {
      if (lines.some(line => line.startsWith('@')) || node.querySelector(videoIdentity)) return node;
      fallback ??= node;
    }
  }
  return fallback;
}

export function* douyinSearchCards(root: ParentNode, allowed: (element: HTMLElement) => boolean) {
  const seen = new Set<HTMLElement>();
  const seeds = `${listItem}, ${cardSelector}, ${videoIdentity}, ${videoMarker}, ${cover}, ` +
    'a[href*="/video/"], a[href*="modal_id="], [data-href*="/video/"], [data-url*="/video/"]';
  for (const seed of root.querySelectorAll<HTMLElement>(seeds)) {
    if (!(seed instanceof HTMLElement)) continue;
    const surface = searchSurface(seed, allowed);
    if (!surface || seen.has(surface)) continue;
    seen.add(surface);
    if (!allowed(surface) || surface.querySelector('a[href*="/note/"], a[href*="live.douyin.com"]')) continue;
    const lines = surface.innerText.split('\n').map(line => line.trim()).filter(Boolean);
    if (lines[0] === '相关搜索') continue;
    const marker = surface.matches(videoMarker) ? surface : surface.querySelector<HTMLElement>(videoMarker);
    const timing = lines.find(line => duration.test(line))?.match(duration) ?? null;
    const image = surface.querySelector<HTMLElement>(cover);
    const timedCover = timing && (image || (lines.some(line => line.startsWith('@')) ? surface : null));
    const evidence = marker || timedCover;
    const id = douyinCardId(surface, evidence);
    if (!id && !evidence) continue;
    const description = surface.querySelector<HTMLElement>('[data-e2e="video-desc"], [data-e2e="search-card-title"], h2, h3, .title')?.innerText.trim();
    const link = surface.matches('a') ? surface : surface.querySelector<HTMLElement>('a[href*="/video/"], a[href*="modal_id="]');
    const title = description || link?.title || link?.getAttribute('aria-label') ||
      lines.find(line => !duration.test(line) && !count.test(line) && !/^[@·]|^\d+天前$/.test(line)) ||
      surface.querySelector('img')?.alt || `抖音视频 ${id}`;
    const author = surface.querySelector<HTMLElement>('[data-e2e="video-author-name"], a[href*="/user/"], .author')?.innerText ||
      lines.find(line => line.startsWith('@'))?.split('·')[0];
    yield {
      surface, url: id ? `https://www.douyin.com/video/${id}` : '', title,
      author: author?.replace(/^@\s*/, '').trim(),
      metrics: lines.find(line => count.test(line)) || timing?.[1]
    };
  }
}
