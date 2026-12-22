import type { WebContents } from 'electron';
import { douyinVideoId, isPlatformUrl, workKey } from './video-work-url.ts';

export function bindPickerNavigation(contents: WebContents, platform: 'douyin' | 'xiaohongshu', enabled: () => boolean) {
  const site = { hosts: [`${platform}.com`] };
  const isDetail = (url: string) => platform === 'douyin' ? Boolean(douyinVideoId(url)) :
    isPlatformUrl(site, url) && Boolean(workKey(platform, url, true));
  let pending: { request: string; page: string; deadline: number } | undefined;
  contents.ipc.handle('video-picker:resolve', (event, request: string) => {
    if (event.senderFrame !== contents.mainFrame) return false;
    pending = undefined;
    const page = contents.getURL();
    if (!request || !enabled() || !isPlatformUrl(site, page) || isDetail(page)) return false;
    const path = new URL(page).pathname;
    if (platform === 'douyin' ? !/^\/search(?:\/|$)/.test(path) : !/^\/(?:explore|search_result(?:_ai)?|user\/profile\/[\w-]+)?\/?$/.test(path)) return false;
    pending = { request, page, deadline: Date.now() + 6000 };
    return true;
  });
  const capture = (url: string) => {
    const current = pending;
    pending = undefined;
    if (!current || current.deadline < Date.now() || current.page !== contents.getURL() ||
        !enabled() || !isDetail(url)) return false;
    contents.send('video-picker:detail', current.request, url);
    return true;
  };
  contents.on('will-navigate', (event, url) => {
    if (capture(url)) event.preventDefault();
  });
  contents.on('did-navigate', () => { pending = undefined; });
  return capture;
}
