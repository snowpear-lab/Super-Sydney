import type { VideoCollectionAnchor, VideoPickerState } from '../shared.ts';
import { douyinCardAttributes, douyinCardId, douyinSearchCards } from './douyin-video-cards.ts';
import type { CollectionPage } from './video-collection-dom.ts';
import { pageBarrier, searchRoots } from './video-search.ts';
import { readVideoSearchStats } from './video-search-stats.ts';
import { douyinVideoId, isPlatformUrl, selectionKey, workKey } from './video-work-url.ts';
import { playerCards } from './web-video.ts';
import { isXPage, xPostUrl, xVideoPosts } from './x-video.ts';

type VideoPick = PickCard & { surface: HTMLElement; checkNote?: boolean };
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
const xhsCard = '.note-item, .note-card, [data-note-id], [data-testid="note-card"], article, [role="listitem"]';
const xhsCover = 'img, picture, .cover, video, [style*="background-image"]';
const xhsVideo = 'video, [data-note-type="video"], [data-type="video"], [class*="play-icon" i], [class*="playIcon" i], [class*="video-icon" i], [class*="video-duration" i], [aria-label*="视频"], [aria-label*="播放"], [data-testid*="video" i], use[*|href*="play" i], use[*|href*="video" i]';

function visible(element: Element): boolean {
  const bounds = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  return bounds.width > 0 && bounds.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
}

function isVideoNote(surface: HTMLElement): boolean {
  if (surface.matches(xhsVideo) || surface.querySelector(xhsVideo)) return true;
  const cover = surface.matches('.cover') ? surface : surface.querySelector('.cover');
  return Array.from(cover?.querySelectorAll('[class*="duration" i], time[datetime^="PT"]') ?? [])
    .some(label => label instanceof HTMLElement && visible(label) && /^(?:\d{1,2}:)?\d{1,3}:[0-5]\d$/.test(label.innerText.trim()));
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

type SearchPlatform = Pick<VideoPickerState, 'platform' | 'hosts' | 'custom'> & { selected?: string[] };

function findPicks(state: SearchPlatform, roots: ParentNode[], searching = false) {
  const available = searching ? visible : inFrame;
  const picks = new Map<string | HTMLElement, VideoPick>();
  const add = (pick: VideoPick) => {
    const { url, title } = pick;
    if (!title || url.length > 4096 || !isPlatformUrl(state, url)) return;
    const key = selectionKey(state.platform, url, pick.playerKey);
    if (!picks.has(key)) picks.set(key, { ...pick, title: title.slice(0, 160) });
  };
  const activeId = state.platform === 'douyin' && douyinVideoId(location.href);
  const douyin = state.platform === 'douyin';
  const douyinSearch = douyin && /^\/search(?:\/|$)/.test(location.pathname);
  for (const root of roots) {
    if (isXPage(location.href)) {
      for (const post of xVideoPosts(root, xPostUrl)) {
        if (available(post.surface)) add(post);
      }
      continue;
    }
    const anchoredPlayers = new Set<HTMLElement>();
    if (state.custom && root === document) {
      for (const pick of playerCards(available)) {
        const chosen = state.selected?.includes(selectionKey(state.platform, pick.url, pick.playerKey));
        const link = pick.surface.closest<HTMLAnchorElement>('a[href]');
        if (!chosen && (pick.surface.closest(ignore) || pick.surface.clientWidth < 120 || pick.surface.clientHeight < 80 ||
            (link?.matches(detailLink) && link.href !== location.href && isPlatformUrl(state, link.href)))) continue;
        anchoredPlayers.add(pick.surface);
        add(pick);
      }
    }
    if (douyin) {
      // 搜索页可能预挂载弹层播放器，不能因此跳过整页卡片。
      if (searching && !douyinSearch) continue;
      if (!searching && (activeId || root.querySelector(`:is(${modal}) video`))) {
        const players = Array.from(root.querySelectorAll('video')).filter(video => inFrame(video) && !video.closest(ignore))
          .sort((left, right) => right.clientWidth * right.clientHeight - left.clientWidth * left.clientHeight);
        const player = players.find(video => video.closest(modal)) ||
          (activeId && players.find(video => !video.closest(`${resultSelector}, li, [role="listitem"]`)));
        if (player) {
          const dialog = player.closest<HTMLElement>(modal);
          const id = activeId || dialog?.getAttribute('data-e2e-vid')?.match(/^\d{15,20}$/)?.[0] ||
            (dialog && douyinCardId(dialog, player));
          if (!id) continue;
          add({
            surface: player, url: `https://www.douyin.com/video/${id}`,
            title: text(dialog || root, '[data-e2e="video-desc"], h1, .video-title', 160) || document.title || `抖音视频 ${id}`
          });
          continue;
        }
        if (activeId) continue;
      }
      for (const card of douyinSearchCards(root, surface => !surface.closest(ignore) &&
          !(searching && surface.closest('[role="dialog"]')) && available(surface))) {
        if (card.url) {
          add(card);
          continue;
        }
        // 点击封面取链接只用于搜索页，其他列表只收已带作品编号的卡片。
        if (!douyinSearch) continue;
        const cached = resolved.get(card.surface);
        const url = cached?.signature === signature(card) ? cached.url : covers.get(coverKey(card));
        if (url) add({ ...card, url });
        else picks.set(card.surface, card);
      }
      if (douyinSearch) continue;
    }
    const xhs = state.platform === 'xiaohongshu';
    if (xhs && workKey(state.platform, location.href, true)) {
      if (searching) continue;
      const player = Array.from(root.querySelectorAll('video')).filter(video =>
        inFrame(video) && !video.closest(`${ignore}, header, .note-item, .note-card`) && video.clientWidth >= 128 && video.clientHeight >= 96
      ).sort((left, right) => right.clientWidth * right.clientHeight - left.clientWidth * left.clientHeight)[0];
      if (player) add({ surface: player, url: location.href, title: text(root, '#detail-title, h1, #detail-desc', 160) || document.title || '小红书视频笔记' });
      continue;
    }
    const cards = new Map<HTMLElement, Map<string, HTMLAnchorElement>>();
    const candidates = xhs || state.custom ? 'a[href]' : `${detailLink}, :is(${cardSelector}) a[href], a:is(${cardSelector})[href]`;
    for (const link of root.querySelectorAll<HTMLAnchorElement>(candidates)) {
      if (!link.getAttribute('href') || link.getAttribute('href')?.startsWith('#') || link.closest(ignore) ||
          !isPlatformUrl(state, link.href) || link.href.length > 4096) continue;
      if (!xhs && /\/(?:user|profile|author|login|signup|space|topic)\//i.test(link.pathname)) continue;
      const key = workKey(state.platform, link.href, xhs);
      if (!key) continue;
      const surface = link.closest<HTMLElement>(xhs ? xhsCard : state.custom
        ? `${cardSelector}, figure, li, [role="listitem"], [data-video-id], [itemtype*="VideoObject"]` : cardSelector) ?? link;
      if (!available(surface)) continue;
      if (state.custom) {
        if (link.href === location.href || Array.from(surface.querySelectorAll('video')).some(video => anchoredPlayers.has(video))) continue;
        const marked = surface.matches('[data-video-id],[itemtype*="VideoObject"],[class*="video" i]') ||
          surface.querySelector('video,[class*="play-icon" i],[class*="duration" i],[aria-label*="播放"],[aria-label*="play" i]') ||
          /\b\d{1,3}:\d\d\b/.test(surface.innerText);
        if (!link.matches(detailLink) && !(marked && (link.querySelector('img,picture') ||
          surface.querySelectorAll('a[href]').length === 1))) continue;
      } else if (!xhs && !link.matches(detailLink) && (searching || surface.querySelector(detailLink))) continue;
      if (state.platform === 'douyin' && !/\/video\/[\w-]+|[?&]modal_id=[\w-]+/.test(link.href)) continue;
      if (state.platform === 'bilibili' && !workKey(state.platform, link.href, true)) continue;
      const links = cards.get(surface) ?? new Map<string, HTMLAnchorElement>();
      const previous = links.get(key);
      if (!previous || (xhs && link.search && (!previous.search || link.matches('a.cover')))) links.set(key, link);
      cards.set(surface, links);
    }
    for (const [card, links] of cards) {
      for (const link of links.values()) {
        const surface = links.size === 1 ? card : link;
        if (surface !== card && !available(surface)) continue;
        const title = text(surface, 'h1, h2, h3, .title, [class*="card-title"], [data-e2e="video-desc"], #video-title', 160) ||
          link.title || link.getAttribute('aria-label') || link.innerText?.trim() || surface.querySelector('img')?.alt ||
          surface.innerText?.trim().split('\n')[0] || (state.custom && surface.querySelector('video') ? '网页视频' : '');
        const checkNote = xhs && !isVideoNote(surface);
        if (checkNote && !surface.querySelector(xhsCover) && !surface.matches('.cover')) continue;
        add({ surface, url: link.href, title: title || (xhs ? '小红书视频笔记' : ''), checkNote });
      }
    }
    if (searching || state.custom || douyin) continue;
    if (xhs) {
      for (const surface of root.querySelectorAll<HTMLElement>(xhsCard)) {
        if (cards.has(surface) || surface.closest(ignore) || surface.querySelector(xhsCard) || !inFrame(surface)) continue;
        const cover = surface.querySelector<HTMLElement>(xhsCover);
        if (!cover || !inFrame(cover) || cover.closest('a[href], button, [role="button"]')) continue;
        const title = text(surface, '.title, [class*="card-title"], h2, h3', 160) || surface.querySelector('img')?.alt;
        if (!title || /大家都在搜|相关搜索/.test(title)) continue;
        const pick = { surface, title, url: '', checkNote: true };
        const cached = resolved.get(surface);
        if (cached?.signature === signature(pick)) add({ ...pick, url: cached.url });
        else picks.set(surface, pick);
      }
      continue;
    }
    if (!picks.size || /\/(?:video|explore|shorts|detail|feed|search_result|discovery\/item)\/[^/]+|[?&](modal_id|v)=/.test(location.href)) {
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
  const scope = surface instanceof HTMLVideoElement ? surface.closest(`${modal}, .xgplayer, .note-container, .video-player`) || surface : surface;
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
    ...(pick.playerKey && { playerKey: pick.playerKey }),
    description: pick.description?.slice(0, 400) || text(surface, '.desc, .description, [class*="video-desc"], [data-e2e="video-desc"], p', 400),
    author: pick.author || text(surface, '.author, .up-name, .username, .user-name, .bili-video-card__info--author, [data-e2e="video-author-name"], [class*="author-name"]', 80),
    metrics: text(surface, '.like-wrapper, [class*="stat"], [class*="play-count"], [data-e2e="video-like-count"], [class*="like-count"]', 120) || pick.metrics
  };
}

// 同一网页内切换关键词时，按节点和作品一起识别残留卡片。新页面会重新运行预加载脚本。
let beforeSearch = new WeakMap<HTMLElement, string>();

export function readVideoSearchPage(state: SearchPlatform, phase: 'snapshot' | 'new' | 'all' = 'all') {
  if (phase === 'snapshot') beforeSearch = new WeakMap();
  const roots = searchRoots(state.hosts);
  const error = isPlatformUrl(state, location.href) ? pageBarrier(roots, visible) : '页面已离开平台，请返回首页';
  const cards = [];
  if (!error) {
    for (const [key, pick] of findPicks(state, roots, true)) {
      if (typeof key !== 'string' || !pick.url || pick.checkNote) continue;
      if (phase === 'snapshot') {
        beforeSearch.set(pick.surface, key);
        continue;
      }
      if (phase === 'new' && beforeSearch.get(pick.surface) === key) continue;
      const stats = readVideoSearchStats(pick.surface, visible);
      cards.push({ ...cardData(pick), stats });
      if (cards.length >= 120) break;
    }
  }
  return { error, cards, documentId: performance.timeOrigin };
}

export type VideoSearchPage = ReturnType<typeof readVideoSearchPage>;

export function mountVideoPicker(toggle: (card: PickCard) => void, resolve: (request: string) => Promise<boolean>,
  checkNote: (url: string) => Promise<Pick<CollectionPage, 'noteType' | 'barrier'>>) {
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
    .manual{left:10px;bottom:10px}
    .target{position:absolute;inset:0;pointer-events:auto;cursor:crosshair}
    .manual:not([hidden]) ~ output{max-width:calc(100% - 224px)}
    output{inset:auto 50% 10px auto;transform:translateX(50%);width:max-content;max-width:calc(100% - 44px);white-space:normal;font-weight:500}
  `;
  const hint = document.createElement('output');
  const manual = document.createElement('button');
  manual.type = 'button';
  manual.className = 'manual';
  const target = document.createElement('div');
  target.className = 'target';
  target.hidden = true;
  shadow.append(style, target, manual, hint);
  document.documentElement.append(host);
  let state: VideoPickerState;
  let frame = 0;
  const buttons = new Map<string | HTMLElement, HTMLButtonElement>();
  let pending: PendingPick | undefined;
  let checking: VideoPick | undefined;
  const noteTypes = new Map<string, 'video' | 'image'>();
  let poll = 0;
  let notice = '';
  let noticeTimer = 0;
  let roots: ParentNode[] = [];
  let refreshRoots = true;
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
  manual.onclick = event => {
    if (!event.isTrusted) return;
    target.hidden = !target.hidden;
    finish();
  };
  const cancelManual = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || target.hidden) return;
    target.hidden = true;
    finish();
  };
  target.onclick = event => {
    if (!event.isTrusted || target.hidden) return;
    target.hidden = true;
    const barrier = pageBarrier(roots, visible);
    if (barrier || !state.custom || isXPage(location.href) || !isPlatformUrl(state, location.href)) return finish(barrier);
    const videos = Array.from(document.querySelectorAll('video')).filter(video => {
      const rect = video.getBoundingClientRect();
      return visible(video) && !video.closest('[hidden],[inert],[aria-hidden="true"]') &&
        rect.left <= event.clientX && rect.right >= event.clientX && rect.top <= event.clientY && rect.bottom >= event.clientY;
    });
    if (videos.length !== 1) return finish('请点选一个可见的网页视频，暂不支持跨站嵌入的播放器');
    const [pick] = playerCards(video => video === videos[0]);
    if (!pick) return finish('无法确认唯一的视频来源，请先播放或打开详情页再选片');
    const checked = state.selected.includes(selectionKey(state.platform, pick.url, pick.playerKey));
    if (!checked && !state.remaining) return finish('已选满 60 条');
    toggle(cardData(pick));
    finish(checked ? '已取消锚定' : `已锚定「${pick.title.slice(0, 32)}」`);
  };
  const verifyNote = async (pick: VideoPick) => {
    const page = location.href;
    const key = workKey(state.platform, pick.url);
    checking = pick;
    schedule();
    const result = await checkNote(pick.url).catch(() => null);
    if (checking !== pick) return;
    checking = undefined;
    if (location.href !== page || pageBarrier(roots, visible)) return finish();
    const current = findPicks(state, roots).get(key);
    if (current?.surface !== pick.surface || current.url !== pick.url) return finish('卡片已变化，请重新锚定');
    if (result?.barrier) return finish(result.barrier);
    if (!result?.noteType) return finish('暂时无法确认视频，请打开笔记后在播放器上锚定');
    noteTypes.set(key, result.noteType);
    if (result.noteType === 'image') return finish('这条是图文笔记，请在「筛选」中选择「视频」');
    if (state.remaining && !state.selected.includes(key)) toggle(cardData(current));
    finish();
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
    if (blocked) return finish();
    if (Date.now() >= deadline) return finish('未读到这条视频的作品链接，请检查视频是否能打开后重试');
    if (!pending.opened) return;
    if (state.platform === 'xiaohongshu') {
      if (location.href !== page) {
        const key = isPlatformUrl(state, location.href) && workKey(state.platform, location.href, true);
        if (!key || (detailUrl && workKey(state.platform, detailUrl) !== key)) return finish('页面已切换，已取消锚定');
        const player = picks.get(key);
        if (!player || !(player.surface instanceof HTMLVideoElement)) return;
        resolved.set(surface, { signature: pending.signature, url: player.url });
        noteTypes.set(key, 'video');
        if (state.remaining && !state.selected.includes(key)) toggle({ ...card, url: player.url });
        return finish();
      }
      const current = Array.from(picks.values()).find(pick => pick.surface === surface);
      if (!current || signature(current) !== pending.signature) return finish('卡片已变化，请重新锚定');
      const url = detailUrl || current.url;
      if (!url) return;
      if (!isPlatformUrl(state, url) || !workKey(state.platform, url, true) ||
          (current.url && workKey(state.platform, current.url) !== workKey(state.platform, url))) return finish('笔记链接不一致，请重试');
      resolved.set(surface, { signature: pending.signature, url });
      finish();
      void verifyNote({ ...current, url });
      return;
    }
    if (state.platform !== 'douyin') return finish();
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
  const observer = new MutationObserver(records => {
    if (records.some(record => record.type === 'childList')) refreshRoots = true;
    schedule();
  });
  const events = ['scroll', 'load', 'loadedmetadata', 'transitionend'];
  const disconnect = () => {
    observer.disconnect();
    for (const root of roots) for (const event of events) root.removeEventListener(event, schedule, true);
  };
  const observe = (root: ParentNode) => {
    observer.observe(root, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: [...douyinCardAttributes, 'hidden', 'aria-hidden', 'class', 'inert', 'data-note-type', 'data-type', 'aria-label', 'href', 'data-testid', 'src', 'data-src', 'data-hls-src', 'data-video-src']
    });
    for (const event of events) root.addEventListener(event, schedule, true);
  };
  const render = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (refreshRoots) {
      refreshRoots = false;
      const next = searchRoots(state.hosts);
      if (next.length !== roots.length || next.some((root, index) => root !== roots[index])) {
        disconnect();
        roots = next;
        roots.forEach(observe);
      }
    }
    const blocked = pageBarrier(roots, visible);
    manual.hidden = !state.custom || isXPage(location.href) || Boolean(blocked) || !isPlatformUrl(state, location.href);
    if (manual.hidden) target.hidden = true;
    manual.textContent = target.hidden ? '手动选片' : '取消选片';
    const picks = findPicks(state, blocked || !target.hidden ? [] : roots);
    resolvePending(picks, blocked);
    const selected = new Set(state.selected);
    for (const [key, pick] of picks) {
      if (!pick.checkNote || typeof key !== 'string' || selected.has(key)) continue;
      if (noteTypes.get(key) === 'image') picks.delete(key);
      if (noteTypes.get(key) === 'video') pick.checkNote = false;
    }
    for (const [key, button] of buttons) if (!picks.has(key)) {
      button.remove();
      buttons.delete(key);
    }
    hint.hidden = !pending && !checking && !notice && picks.size > 0 && state.remaining > 0;
    hint.textContent = blocked || (!target.hidden ? '点击要锚定的视频，按 Esc 取消' : '') || (pending || checking ? '正在识别这条视频…' : notice) ||
      (state.remaining === 0 ? '已选满 60 条，请取消部分选择或先下载' : isXPage(location.href)
        ? '请打开含单个视频的 X 帖子，播放后在视频左上角点「＋ 锚定」' : state.platform === 'xiaohongshu'
        ? '未找到可选视频，请在「筛选」中选择「视频」或打开视频笔记' : '未找到视频卡片，请滚动查看结果或打开视频详情');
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
      const busy = pending?.surface === surface || checking?.url === url;
      button.textContent = busy ? '识别中…' : checked ? '✓ 已锚定' : pick.checkNote ? '识别锚定' : '＋ 锚定';
      button.disabled = busy || (!checked && (state.remaining === 0 || Boolean(checking && pick.checkNote)));
      button.setAttribute('aria-pressed', String(checked));
      button.setAttribute('aria-label', `${checked ? '取消锚定' : '锚定'} ${title}`);
      button.title = pick.checkNote && !checked ? `检查「${title}」，确认是视频后自动锚定` : title;
      button.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        if (!event.isTrusted || !surface.isConnected || pageBarrier(roots, visible)) return;
        const current = findPicks(state, roots).get(key);
        if (current?.surface !== surface || current.url !== url || (original && signature(current) !== original)) return schedule();
        finish();
        if (!url) void start(current);
        else if (pick.checkNote && !checked) void verifyNote(current);
        else toggle(cardData(current));
      };
    }
  };
  window.addEventListener('keydown', cancelManual, true);
  window.addEventListener('resize', schedule);
  const interrupts = ['pointerdown', 'keydown', 'wheel'];
  for (const name of interrupts) window.addEventListener(name, interrupt, true);
  return {
    detail(request: string, url: string) {
      if (pending?.request !== request) return;
      pending.detailUrl = url;
      render();
    },
    update(next: VideoPickerState) { state = next; refreshRoots = true; render(); },
    dispose() {
      checking = undefined;
      finish();
      cancelAnimationFrame(frame);
      disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('keydown', cancelManual, true);
      for (const name of interrupts) window.removeEventListener(name, interrupt, true);
      host.remove();
    }
  };
}
