import type { VideoCollectionAnchor, VideoPickerState } from '../shared.ts';
import { pageBarrier } from './video-search.ts';
import { isPlatformUrl, workKey } from './video-work-url.ts';

type VideoPick = PickCard & { surface: HTMLElement };
type PickCard = Partial<VideoCollectionAnchor> & { url: string; title: string };

const resultSelector = [
  '[data-e2e="search-card-item"]', '[data-e2e="search-result-video"]', '.bili-video-card', '.video-list-item',
  'section.note-item', '[class*="video-item"]', '[class*="result-item"]', '[class*="feed-item"]',
  '.video-card', 'ytd-video-renderer', 'ytd-rich-item-renderer'
].join(',');
const cardSelector = `${resultSelector}, article`;
const detailLink = [
  '/video/', '/explore/', '/search_result/', '/discovery/item/', '/note/', '/watch', '/shorts/',
  '/feed/', '/detail/', 'modal_id=', 'objectId=', '/videos/', '/photo/'
].map(part => `a[href*="${part}"]`).join(',');
const ignore = 'aside, nav, [class*="recommend-card"], [class*="related-list"], [aria-hidden="true"], [hidden], [inert]';

function visible(element: Element): boolean {
  const bounds = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  return bounds.width > 0 && bounds.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
}

function inFrame(element: HTMLElement): boolean {
  const bounds = element.getBoundingClientRect();
  return Math.min(innerHeight, bounds.bottom) - Math.max(0, bounds.top) >= 36 &&
    Math.min(innerWidth, bounds.right) - Math.max(0, bounds.left) >= 84 && visible(element);
}

function text(parent: ParentNode, selector: string, length: number): string {
  return parent.querySelector<HTMLElement>(selector)?.innerText?.trim().slice(0, length) || '';
}

function findPicks(state: VideoPickerState, roots: ParentNode[]): Map<string, VideoPick> {
  const picks = new Map<string, VideoPick>();
  const add = (surface: HTMLElement, url: string, title: string) => {
    if (!title || url.length > 4096 || !isPlatformUrl(state, url)) return;
    const key = workKey(state.platform, url);
    if (!picks.has(key)) picks.set(key, { surface, url, title: title.slice(0, 160) });
  };
  for (const root of roots) {
    const cards = new Map<HTMLElement, Map<string, HTMLAnchorElement>>();
    for (const link of root.querySelectorAll<HTMLAnchorElement>(`${detailLink}, :is(${cardSelector}) a[href], a:is(${cardSelector})[href]`)) {
      if (!link.getAttribute('href') || link.getAttribute('href')?.startsWith('#') || link.closest(ignore) ||
          !isPlatformUrl(state, link.href) || link.href.length > 4096 ||
          /\/(?:user|profile|author|login|signup|space|topic)\//i.test(link.pathname)) continue;
      const surface = link.closest<HTMLElement>(cardSelector) ?? link;
      if (!inFrame(surface) || (!link.matches(detailLink) && surface.querySelector(detailLink))) continue;
      if (state.platform === 'douyin' && !/\/video\/[\w-]+|[?&]modal_id=[\w-]+/.test(link.href)) continue;
      if (state.platform === 'bilibili' && !/^\/video\/[\w-]+/.test(link.pathname)) continue;
      if (state.platform === 'xiaohongshu' && (!/^\/(explore|search_result|discovery\/item)\/[\w-]+/.test(link.pathname) ||
          !surface.querySelector('video, .play-icon, .video-icon, [class*="play-icon"], [class*="video-duration"], [aria-label*="视频"], use[*|href*="play"], use[*|href*="video"]'))) continue;
      const links = cards.get(surface) ?? new Map<string, HTMLAnchorElement>();
      const key = workKey(state.platform, link.href);
      if (!links.has(key)) links.set(key, link);
      cards.set(surface, links);
    }
    for (const [card, links] of cards) {
      for (const link of links.values()) {
        const surface = links.size === 1 ? card : link;
        if (surface !== card && !inFrame(surface)) continue;
        const title = text(surface, 'h1, h2, h3, .title, [class*="card-title"], [data-e2e="video-desc"], #video-title', 160) ||
          link.title || link.getAttribute('aria-label') || link.innerText?.trim() || surface.querySelector('img')?.alt ||
          surface.innerText?.trim().split('\n')[0];
        add(surface, link.href, title || '');
      }
    }
    if (!picks.size || /\/(?:video|explore|shorts|detail|feed|search_result|discovery\/item)\/[^/]+|[?&](modal_id|v)=/.test(location.href)) {
      const main = Array.from(root.querySelectorAll('video')).filter(video =>
        inFrame(video) && !video.closest(`${ignore}, ${resultSelector}`) &&
        video.clientWidth >= 180 && video.clientHeight >= 120
      ).sort((left, right) => right.clientWidth * right.clientHeight - left.clientWidth * left.clientHeight)[0];
      if (main && (!/\/search(?:\/|$)/.test(location.pathname) || location.search.includes('modal_id='))) {
        add(main, location.href, text(root, 'h1, .video-title, #detail-title, [data-e2e="video-desc"]', 160) || document.title);
      }
    }
  }
  return picks;
}

export function mountVideoPicker(toggle: (card: PickCard) => void) {
  const host = document.createElement('div');
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483646!important;';
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    button,output{font:600 14px/1.4 system-ui,sans-serif;color:#fff;background:#193875;border:1px solid white;
      border-radius:7px;box-shadow:0 1px 5px #0005;padding:5px 10px;white-space:nowrap;position:absolute}
    button{pointer-events:auto;cursor:pointer;min-height:32px}
    button[aria-pressed="true"]{background:#096046}
    button:focus-visible{outline:3px solid #ffce52;outline-offset:2px}
    button:disabled{background:#454d59;cursor:default}
    output{inset: auto 10px 10px auto;max-width:calc(100% - 44px);white-space:normal;font-weight:500}
  `;
  const hint = document.createElement('output');
  shadow.append(style, hint);
  document.documentElement.append(host);
  let state: VideoPickerState;
  let frame = 0;
  const buttons = new Map<string, HTMLButtonElement>();
  const roots: ParentNode[] = [document];
  const schedule = () => { if (!frame) frame = requestAnimationFrame(render); };
  const observer = new MutationObserver(schedule);
  const observe = (root: ParentNode) => {
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['href', 'hidden', 'aria-hidden', 'class'] });
    root.addEventListener('scroll', schedule, true);
    root.addEventListener('load', schedule, true);
    root.addEventListener('transitionend', schedule, true);
  };
  const render = () => {
    frame = 0;
    for (const app of document.querySelectorAll('wujie-app')) {
      if (app.shadowRoot && !roots.includes(app.shadowRoot)) {
        roots.push(app.shadowRoot);
        observe(app.shadowRoot);
      }
    }
    const blocked = pageBarrier(roots, visible);
    const picks = blocked ? new Map<string, VideoPick>() : findPicks(state, roots);
    const selected = new Set(state.selected);
    for (const [key, button] of buttons) if (!picks.has(key)) {
      button.remove();
      buttons.delete(key);
    }
    hint.hidden = !!picks.size && state.remaining > 0;
    hint.textContent = blocked || (state.remaining === 0 ? '已选满 60 条，请取消部分选择或先下载' : '未找到视频卡片，请滚动查看结果或打开视频详情');
    for (const [key, pick] of picks) {
      const { surface, url, title } = pick;
      const checked = selected.has(key);
      let button = buttons.get(key);
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        shadow.append(button);
        buttons.set(key, button);
      }
      const rect = surface.getBoundingClientRect();
      button.style.left = `${Math.min(innerWidth - 88, Math.max(4, rect.left + 6))}px`;
      button.style.top = `${Math.max(2, Math.min(innerHeight - 34, rect.bottom - 34, rect.top + 6))}px`;
      button.textContent = checked ? '✓ 已锚定' : '＋ 锚定';
      button.disabled = !checked && state.remaining === 0;
      button.setAttribute('aria-pressed', String(checked));
      button.setAttribute('aria-label', `${checked ? '取消锚定' : '锚定'} ${title}`);
      button.title = title;
      button.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        if (!event.isTrusted || !surface.isConnected || pageBarrier(roots, visible)) return;
        const current = findPicks(state, roots).get(key);
        if (current?.surface !== surface || current.url !== url) return schedule();
        toggle({
          url, title: current.title,
          description: text(surface, '.desc, .description, [class*="video-desc"], [data-e2e="video-desc"], p', 400),
          author: text(surface, '.author, .up-name, .username, .user-name, [data-e2e="video-author-name"], [class*="author-name"]', 80),
          metrics: text(surface, '.like-wrapper, [class*="stat"], [class*="play-count"], [data-e2e="video-like-count"], [class*="like-count"]', 120)
        });
      };
    }
  };
  observe(document);
  window.addEventListener('resize', schedule);
  return {
    update(next: VideoPickerState) { state = next; schedule(); },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      for (const root of roots) {
        root.removeEventListener('scroll', schedule, true);
        root.removeEventListener('load', schedule, true);
        root.removeEventListener('transitionend', schedule, true);
      }
      window.removeEventListener('resize', schedule);
      host.remove();
    }
  };
}
