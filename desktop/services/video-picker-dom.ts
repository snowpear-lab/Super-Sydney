import type { VideoCollectionAnchor, VideoPickerState } from '../shared.ts';
import { douyinCardAttributes, douyinCardId, douyinSearchCards } from './douyin-video-cards.ts';
import { pageBarrier } from './video-search.ts';
import { douyinVideoId, isPlatformUrl, workKey } from './video-work-url.ts';

type VideoPick = PickCard & { surface: HTMLElement };
type PickCard = Partial<VideoCollectionAnchor> & { url: string; title: string };
type PendingPick = {
  request: string;
  page: string;
  surface: HTMLElement;
  signature: string;
  cover: string;
  card: PickCard;
  deadline: number;
  opened: boolean;
  detailUrl?: string;
};

const resolved = new WeakMap<HTMLElement, { signature: string; url: string }>();
const covers = new Map<string, string>();
const modal = '[role="dialog"], [data-e2e="feed-active-video"]';

const resultSelector = [
  '[data-e2e="search-card-item"]', '[data-e2e="search-result-video"]', '.bili-video-card', '.video-list-item',
  '.note-item', '[class*="video-item"]', '[class*="result-item"]', '[class*="feed-item"]',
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

function coverKey(pick: VideoPick): string {
  const image = pick.surface.querySelector('img');
  const cover = image?.currentSrc || image?.src || pick.surface.querySelector('video')?.poster;
  return cover?.startsWith('https:') ? JSON.stringify([location.pathname, pick.title, pick.author, cover]) : '';
}

function signature(pick: VideoPick): string {
  return coverKey(pick) || JSON.stringify([pick.title, pick.author]);
}

function findPicks(state: VideoPickerState, roots: ParentNode[]) {
  const picks = new Map<string | HTMLElement, VideoPick>();
  const add = (pick: VideoPick) => {
    const { url, title } = pick;
    if (!title || url.length > 4096 || !isPlatformUrl(state, url)) return;
    const key = workKey(state.platform, url);
    if (!picks.has(key)) picks.set(key, { ...pick, title: title.slice(0, 160) });
  };
  const activeId = state.platform === 'douyin' && douyinVideoId(location.href);
  for (const root of roots) {
    if (state.platform === 'douyin' && (activeId || /^\/search(?:\/|$)/.test(location.pathname))) {
      if (activeId || root.querySelector(`:is(${modal}) video`)) {
        const players = Array.from(root.querySelectorAll('video')).filter(video => inFrame(video) && !video.closest(ignore))
          .sort((left, right) => right.clientWidth * right.clientHeight - left.clientWidth * left.clientHeight);
        const player = players.find(video => video.closest(modal)) ||
          (activeId && players.find(video => !video.closest(`${resultSelector}, li, [role="listitem"]`)));
        if (player) {
          const dialog = player.closest<HTMLElement>(modal);
          const id = activeId || (dialog && douyinCardId(dialog, player));
          if (!id) continue;
          add({
            surface: player, url: `https://www.douyin.com/video/${id}`,
            title: text(dialog || root, '[data-e2e="video-desc"], h1, .video-title', 160) || document.title || `抖音视频 ${id}`
          });
          continue;
        }
        if (activeId) continue;
      }
      for (const card of douyinSearchCards(root, surface => !surface.closest(ignore) && inFrame(surface))) {
        if (card.url) {
          add(card);
          continue;
        }
        const cached = resolved.get(card.surface);
        const url = cached?.signature === signature(card) ? cached.url : covers.get(coverKey(card));
        if (url) add({ ...card, url });
        else picks.set(card.surface, card);
      }
      continue;
    }
    const cards = new Map<HTMLElement, Map<string, HTMLAnchorElement>>();
    for (const link of root.querySelectorAll<HTMLAnchorElement>(`${detailLink}, :is(${cardSelector}) a[href], a:is(${cardSelector})[href]`)) {
      if (!link.getAttribute('href') || link.getAttribute('href')?.startsWith('#') || link.closest(ignore) ||
          !isPlatformUrl(state, link.href) || link.href.length > 4096) continue;
      const xhs = state.platform === 'xiaohongshu';
      if (!xhs && /\/(?:user|profile|author|login|signup|space|topic)\//i.test(link.pathname)) continue;
      const key = workKey(state.platform, link.href, xhs);
      if (!key) continue;
      const surface = link.closest<HTMLElement>(cardSelector) ?? link;
      if (!inFrame(surface) || (!xhs && !link.matches(detailLink) && surface.querySelector(detailLink))) continue;
      if (state.platform === 'douyin' && !/\/video\/[\w-]+|[?&]modal_id=[\w-]+/.test(link.href)) continue;
      if (state.platform === 'bilibili' && !/^\/video\/[\w-]+/.test(link.pathname)) continue;
      if (xhs && !surface.querySelector('video, [class*="play-icon" i], [class*="playIcon" i], [class*="video" i], [class*="duration" i], [aria-label*="视频"], [aria-label*="播放"], [data-testid*="video" i], use[*|href*="play" i], use[*|href*="video" i]')) continue;
      const links = cards.get(surface) ?? new Map<string, HTMLAnchorElement>();
      if (!links.has(key) || (xhs && link.matches('a.cover') && link.search)) links.set(key, link);
      cards.set(surface, links);
    }
    for (const [card, links] of cards) {
      for (const link of links.values()) {
        const surface = links.size === 1 ? card : link;
        if (surface !== card && !inFrame(surface)) continue;
        const title = text(surface, 'h1, h2, h3, .title, [class*="card-title"], [data-e2e="video-desc"], #video-title', 160) ||
          link.title || link.getAttribute('aria-label') || link.innerText?.trim() || surface.querySelector('img')?.alt ||
          surface.innerText?.trim().split('\n')[0];
        add({ surface, url: link.href, title: title || (state.platform === 'xiaohongshu' ? '小红书视频笔记' : '') });
      }
    }
    if (state.platform === 'xiaohongshu' ? workKey(state.platform, location.href, true) :
        !picks.size || /\/(?:video|explore|shorts|detail|feed|search_result|discovery\/item)\/[^/]+|[?&](modal_id|v)=/.test(location.href)) {
      const main = Array.from(root.querySelectorAll('video')).filter(video =>
        inFrame(video) && !video.closest(`${ignore}, ${resultSelector}`) &&
        video.clientWidth >= 180 && video.clientHeight >= 120
      ).sort((left, right) => right.clientWidth * right.clientHeight - left.clientWidth * left.clientHeight)[0];
      if (main && (!/\/search(?:\/|$)/.test(location.pathname) || location.search.includes('modal_id='))) {
        add({ surface: main, url: location.href, title: text(root, 'h1, .video-title, #detail-title, [data-e2e="video-desc"]', 160) || document.title });
      }
    }
  }
  return picks;
}

function pageElement(surface: HTMLElement, host: HTMLElement, left: number, top: number) {
  const root = surface.getRootNode() as Document | ShadowRoot;
  return root.elementsFromPoint(left, top).find(element => element !== host);
}

function position(label: HTMLElement, surface: HTMLElement, host: HTMLElement) {
  const rect = surface.getBoundingClientRect();
  const left = Math.min(innerWidth - 84, rect.right - 84, Math.max(0, rect.left + 6));
  const bottom = Math.min(innerHeight, rect.bottom) - 32;
  const scope = surface instanceof HTMLVideoElement ? surface.closest(`${modal}, .xgplayer`) || surface : surface;
  let top = Math.min(bottom, Math.max(2, rect.top + 6));
  while (top <= bottom) {
    const covered = [[2, 2], [82, 2], [42, 16], [2, 30], [82, 30]].some(([offsetX, offsetY]) => {
      const hit = pageElement(surface, host, left + offsetX, top + offsetY);
      return !hit || !scope.contains(hit);
    });
    if (!covered) {
      label.style.left = `${left}px`;
      label.style.top = `${top}px`;
      label.hidden = false;
      return;
    }
    top += 32;
  }
  label.hidden = true;
}

function openTarget(surface: HTMLElement, host: HTMLElement) {
  const controls = 'a[href], button, input, textarea, select, [contenteditable="true"], [data-e2e="video-like-count"]';
  const candidates = Array.from(surface.querySelectorAll<HTMLElement>('video, img, [style*="background-image"], [data-e2e="search-result-video"]'))
    .filter(element => element.clientWidth >= 80 && element.clientHeight >= 48)
    .sort((left, right) => right.clientWidth * right.clientHeight - left.clientWidth * left.clientHeight);
  for (const element of [...candidates, surface]) {
    const rect = element.getBoundingClientRect();
    const left = (Math.max(rect.left, 0) + Math.min(rect.right, innerWidth)) / 2;
    const top = (Math.max(rect.top, 0) + Math.min(rect.bottom, innerHeight)) / 2;
    const target = pageElement(surface, host, left, top);
    if (target instanceof HTMLElement && surface.contains(target) && !target.closest(controls)) return target;
  }
}

function cardData(pick: VideoPick): PickCard {
  const { surface, url, title } = pick;
  return {
    url, title,
    description: text(surface, '.desc, .description, [class*="video-desc"], [data-e2e="video-desc"], p', 400),
    author: pick.author || text(surface, '.author, .up-name, .username, .user-name, [data-e2e="video-author-name"], [class*="author-name"]', 80),
    metrics: text(surface, '.like-wrapper, [class*="stat"], [class*="play-count"], [data-e2e="video-like-count"], [class*="like-count"]', 120) || pick.metrics
  };
}

export function mountVideoPicker(toggle: (card: PickCard) => void, resolve: (request: string) => Promise<boolean>) {
  const host = document.createElement('div');
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483646!important;';
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    button,output{font:600 14px/1.4 system-ui,sans-serif;color:#fff;background:#193875;border:1px solid white;
      border-radius:7px;box-shadow:0 1px 5px #0005;padding:5px 10px;white-space:nowrap;position:absolute}
    button{pointer-events:auto;cursor:pointer;width:84px;height:32px;padding:4px}
    button:hover{background:#2753a6}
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
  const buttons = new Map<string | HTMLElement, HTMLButtonElement>();
  let pending: PendingPick | undefined;
  let poll = 0;
  let notice = '';
  let noticeTimer = 0;
  const roots: ParentNode[] = [document];
  const schedule = () => { if (!frame) frame = requestAnimationFrame(render); };
  const finish = (message = '') => {
    if (pending) {
      pending = undefined;
      window.clearInterval(poll);
      void resolve('').catch(() => undefined);
    }
    window.clearTimeout(noticeTimer);
    notice = message;
    if (message) noticeTimer = window.setTimeout(() => { notice = ''; schedule(); }, 4000);
    schedule();
  };
  const interrupt = (event: Event) => {
    if (pending && event.isTrusted) finish();
  };
  const start = async (pick: VideoPick) => {
    const { surface } = pick;
    const request = crypto.randomUUID();
    const original = signature(pick);
    pending = {
      request, surface, signature: original, cover: coverKey(pick), page: location.href,
      card: cardData(pick), deadline: Date.now() + 6000, opened: false
    };
    poll = window.setInterval(render, 200);
    schedule();
    const enabled = await resolve(request).catch(() => false);
    if (pending?.request !== request) return;
    const current = Array.from(findPicks(state, roots).values()).find(candidate => candidate.surface === surface);
    if (!enabled || pageBarrier(roots, visible) || location.href !== pending.page ||
        !current || signature(current) !== original) return finish('卡片已变化，请重新锚定');
    pending.opened = true;
    if (current.url) return render();
    const target = openTarget(surface, host);
    if (!target) return finish('请滚动到视频封面可见的位置，再点「锚定」');
    target.click();
    schedule();
  };
  const resolvePending = (picks: Map<string | HTMLElement, VideoPick>, blocked: string) => {
    if (!pending) return;
    const { page, surface, card, detailUrl, deadline } = pending;
    if (blocked || state.platform !== 'douyin') return finish();
    if (Date.now() >= deadline) return finish('未读到这条视频的作品链接，请检查视频是否能打开后重试');
    if (!pending.opened) return;
    const activeId = douyinVideoId(location.href);
    if (location.href !== page && (!activeId || (location.pathname !== new URL(page).pathname && !location.pathname.startsWith('/video/')))) {
      return finish('页面已切换，已取消锚定');
    }
    const candidates = Array.from(picks.values());
    const current = candidates.find(pick => pick.surface === surface);
    if (current && signature(current) !== pending.signature) return finish('卡片已变化，请重新锚定');
    const dialog = candidates.find(pick => pick.surface instanceof HTMLVideoElement && pick.surface.closest(modal));
    const ids = new Set([activeId, douyinVideoId(detailUrl || ''), douyinVideoId(current?.url || ''), douyinVideoId(dialog?.url || '')].filter(Boolean));
    if (!ids.size) return;
    if (ids.size !== 1) return finish('作品链接不一致，请重新锚定');
    const [id] = ids;
    const url = `https://www.douyin.com/video/${id}`;
    resolved.set(surface, { signature: pending.signature, url });
    if (pending.cover) {
      covers.set(pending.cover, url);
      if (covers.size > 60) covers.delete(covers.keys().next().value!);
    }
    if (!state.selected.includes(workKey(state.platform, url))) toggle({ ...card, url });
    finish(`已锚定「${card.title.slice(0, 32)}」`);
  };
  const observer = new MutationObserver(schedule);
  const observe = (root: ParentNode) => {
    observer.observe(root, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: [...douyinCardAttributes, 'hidden', 'aria-hidden', 'class', 'inert']
    });
    root.addEventListener('scroll', schedule, true);
    root.addEventListener('load', schedule, true);
    root.addEventListener('transitionend', schedule, true);
  };
  const render = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    for (const app of document.querySelectorAll('wujie-app')) {
      if (app.shadowRoot && !roots.includes(app.shadowRoot)) {
        roots.push(app.shadowRoot);
        observe(app.shadowRoot);
      }
    }
    const blocked = pageBarrier(roots, visible);
    const picks = findPicks(state, blocked ? [] : roots);
    resolvePending(picks, blocked);
    const selected = new Set(state.selected);
    for (const [key, button] of buttons) if (!picks.has(key)) {
      button.remove();
      buttons.delete(key);
    }
    hint.hidden = !pending && !notice && picks.size > 0 && state.remaining > 0;
    hint.textContent = blocked || (pending ? '正在识别这条视频…' : notice) ||
      (state.remaining === 0 ? '已选满 60 条，请取消部分选择或先下载' : '未找到视频卡片，请滚动查看结果或打开视频详情');
    for (const [key, pick] of picks) {
      const { surface, url, title } = pick;
      const checked = typeof key === 'string' && selected.has(key);
      const original = !url && signature(pick);
      let button = buttons.get(key);
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        shadow.append(button);
        buttons.set(key, button);
      }
      position(button, surface, host);
      button.textContent = pending?.surface === surface ? '识别中…' : checked ? '✓ 已锚定' : '＋ 锚定';
      button.disabled = pending?.surface === surface || (!checked && state.remaining === 0);
      button.setAttribute('aria-pressed', String(checked));
      button.setAttribute('aria-label', `${checked ? '取消锚定' : '锚定'} ${title}`);
      button.title = title;
      button.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        if (!event.isTrusted || !surface.isConnected || pageBarrier(roots, visible)) return;
        const current = findPicks(state, roots).get(key);
        if (current?.surface !== surface || current.url !== url || (original && signature(current) !== original)) return schedule();
        finish();
        if (url) toggle(cardData(current));
        else void start(current);
      };
    }
  };
  observe(document);
  window.addEventListener('resize', schedule);
  const interrupts = ['pointerdown', 'keydown', 'wheel'];
  for (const name of interrupts) window.addEventListener(name, interrupt, true);
  return {
    detail(request: string, url: string) {
      if (pending?.request !== request) return;
      pending.detailUrl = url;
      render();
    },
    update(next: VideoPickerState) { state = next; render(); },
    dispose() {
      finish();
      cancelAnimationFrame(frame);
      observer.disconnect();
      for (const root of roots) {
        root.removeEventListener('scroll', schedule, true);
        root.removeEventListener('load', schedule, true);
        root.removeEventListener('transitionend', schedule, true);
      }
      window.removeEventListener('resize', schedule);
      for (const name of interrupts) window.removeEventListener(name, interrupt, true);
      host.remove();
    }
  };
}
