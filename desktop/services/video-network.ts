import type { OnResponseStartedListenerDetails, WebContents } from 'electron';

/** 与页面资源记录同形，详情脚本可以把两者放在一起读。 */
export type NetworkMedia = { name: string; initiatorType: string; responseStatus: number; contentType: string };

const MAX_ENTRIES = 400;
const pages = new Map<number, NetworkMedia[]>();

const isManifest = ({ name, contentType }: NetworkMedia) =>
  /mpegurl/i.test(contentType) || /\.m3u8$/i.test(new URL(name).pathname);

export function recordMedia(entries: NetworkMedia[], details: Pick<OnResponseStartedListenerDetails, 'url' | 'resourceType' | 'statusCode' | 'responseHeaders'>): void {
  if (![200, 206].includes(details.statusCode) || details.url.length > 8192) return;
  const header = Object.entries(details.responseHeaders ?? {}).find(([key]) => key.toLowerCase() === 'content-type')?.[1];
  const entry = {
    name: details.url, initiatorType: details.resourceType === 'media' ? 'video' : 'fetch',
    responseStatus: details.statusCode, contentType: header?.[0]?.split(';')[0].trim() ?? ''
  };
  const manifest = isManifest(entry);
  if (!manifest && !/^(?:(?:video|audio)\/|application\/octet-stream$|$)/i.test(entry.contentType)) return;
  const previous = entries.findIndex(({ name }) => name === entry.name);
  if (previous >= 0) {
    // 清单保持首次加载的顺序，主清单总在前面。
    if (manifest) return;
    entries.splice(previous, 1);
  }
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) entries.splice(Math.max(0, entries.findIndex(item => !isManifest(item))), 1);
}

/**
 * 在网络层记下页面播放器已经加载的视频，只看不改、不额外发请求。
 * 页面自己的资源记录有条数上限，下载完才写入，跨域时还缺状态和类型。
 */
export function captureMedia(contents: WebContents): void {
  const { id } = contents;
  const entries: NetworkMedia[] = [];
  pages.set(id, entries);
  contents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) entries.length = 0;
  });
  contents.once('destroyed', () => pages.delete(id));
  // 每个会话只有一个监听器，重复设置只会换成同一个函数。
  contents.session.webRequest.onResponseStarted({ urls: ['https://*/*'], types: ['xhr', 'media'] }, onResponse);
}

function onResponse(details: OnResponseStartedListenerDetails): void {
  const entries = details.webContentsId === undefined ? undefined : pages.get(details.webContentsId);
  if (entries) recordMedia(entries, details);
}

/** 让隔离环境里的详情脚本读到网络层的记录。 */
export function withNetworkMedia(contents: WebContents, code: string): string {
  return `globalThis.networkMedia = ${JSON.stringify(pages.get(contents.id) ?? [])};\n${code}`;
}

export function capturedManifests(contents: WebContents): string[] {
  return (pages.get(contents.id) ?? []).filter(isManifest).map(({ name }) => name).slice(0, 8);
}
