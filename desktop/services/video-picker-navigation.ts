import type { WebContents } from 'electron';
import { douyinVideoId, isPlatformUrl } from './video-work-url.ts';

export function bindDouyinPickerNavigation(contents: WebContents, enabled: () => boolean) {
  let pending: { request: string; page: string; deadline: number } | undefined;
  contents.ipc.handle('video-picker:resolve', (event, request: string) => {
    if (event.senderFrame !== contents.mainFrame) return false;
    pending = undefined;
    const page = contents.getURL();
    if (!request || !enabled() || !isPlatformUrl({ hosts: ['douyin.com'] }, page) ||
        !/^\/search(?:\/|$)/.test(new URL(page).pathname) || douyinVideoId(page)) return false;
    pending = { request, page, deadline: Date.now() + 6000 };
    return true;
  });
  const capture = (url: string) => {
    const current = pending;
    pending = undefined;
    if (!current || current.deadline < Date.now() || current.page !== contents.getURL() ||
        !enabled() || !douyinVideoId(url)) return false;
    contents.send('video-picker:detail', current.request, url);
    return true;
  };
  contents.on('will-navigate', (event, url) => {
    if (capture(url)) event.preventDefault();
  });
  contents.on('did-navigate', () => { pending = undefined; });
  return capture;
}
