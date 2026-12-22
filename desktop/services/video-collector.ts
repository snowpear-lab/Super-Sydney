import fs from 'node:fs';
import path from 'node:path';
import type {
  VideoCollectionAnchor, VideoCollectionItem, VideoCollectionProgress, VideoPickerState, VideoSearchResult, VideoSearchRow
} from '../shared.ts';
import { writeFileAtomic } from './atomic-file.ts';
import type { VideoPlatformRegistry } from './video-platforms.ts';
import type { VideoSearchPage } from './video-picker-dom.ts';
import { isPlatformUrl, selectionKey } from './video-work-url.ts';
import { webPlayerScripts } from './web-video.ts';
import { isXPage, xDetailScripts, xPostUrl } from './x-video.ts';
import { hasXhsWatermark } from './xhs-video-watermark.ts';
import {
  fetchPlayback, isPlaybackUrl, MAX_VIDEO_BYTES, mediaChunks, RestrictedPlayback, saveHlsPlayback, UnreadableBlob,
  type ApproveMedia, type CapturedPlayback, type MediaFetch, type RemuxPlayback
} from './video-collection-hls.ts';
import {
  cleanText, douyinTitleText, matchesSelectedWork, PLAYER_CDNS, videoAnchor, videoDetailScripts, type CollectionPage, type PlayerMedia
} from './video-collection-dom.ts';

type CollectionBrowser = {
  confirmMediaHost?(platform: string, host: string): Promise<boolean>;
  search(platform: string, query: string, readCurrent?: boolean): Promise<VideoSearchPage['cards']>;
  inspectCollection(platform: string, url: string, ready: string, script: string, timeout: number,
    consume: (finalUrl: string, data: CollectionPage, fetchMedia: MediaFetch) => Promise<void>, fresh?: boolean): Promise<void>;
};

const EXTRA_MEDIA_HOSTS = new Map([
  ['douyin', ['douyincdn.com', 'bytecdn.cn']],
  ['shipinhao', ['finder.video.qq.com', 'video.qq.com']]
]);

function mediaUrls(platform: string, hosts: string[], media: unknown, source: string, approve?: ApproveMedia): string[] {
  const urls = new Set<string>();
  if (Array.isArray(media)) for (const value of media.slice(0, 8)) {
    if (typeof value !== 'string' || value.length > 8192) continue;
    if (isPlaybackUrl(hosts, value, approve) || value.startsWith(`blob:${new URL(source).origin}/`)) urls.add(value);
  }
  if (platform === 'xiaohongshu') return [...urls];
  const rank = (url: string) => url.startsWith('blob:') ? 2 : /\.m3u8(?:[?#]|$)/i.test(url) ? 1 : 0;
  return [...urls].sort((left, right) => rank(left) - rank(right));
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

async function hasVideoTrack(file: string, size: number, webm: boolean): Promise<boolean> {
  const handle = await fs.promises.open(file, 'r');
  try {
    if (webm) {
      const header = Buffer.alloc(Math.min(size, 256 * 1024));
      await handle.read(header, 0, header.length, 0);
      return header.includes('webm') && ['V_VP8', 'V_VP9', 'V_AV1'].some(codec => header.includes(codec));
    }
    const header = Buffer.alloc(32);
    let foundVideo = false;
    let foundData = false;
    let remaining = 4096;
    const scan = async (start: number, end: number, parent: string): Promise<boolean> => {
      for (let offset = start; offset + 8 <= end && remaining-- > 0;) {
        const { bytesRead } = await handle.read(header, 0, Math.min(header.length, end - offset), offset);
        if (bytesRead < 8) return false;
        const type = header.toString('latin1', 4, 8);
        const length = header.readUInt32BE(0);
        const prefix = length === 1 ? 16 : 8;
        if (bytesRead < prefix) return false;
        const boxSize = length === 1 ? Number(header.readBigUInt64BE(8)) : length || end - offset;
        if (boxSize < prefix || boxSize > end - offset) return false;
        if (parent === '' && type === 'mdat' && boxSize > prefix) foundData = true;
        if (parent === 'mdia' && type === 'hdlr' && Math.min(bytesRead, boxSize) >= prefix + 12 &&
            header.toString('latin1', prefix + 8, prefix + 12) === 'vide') foundVideo = true;
        if ((parent === '' && type === 'moov') || (parent === 'moov' && type === 'trak') || (parent === 'trak' && type === 'mdia')) {
          if (!await scan(offset + prefix, offset + boxSize, type)) return false;
        }
        if (foundData && foundVideo) break;
        offset += boxSize;
      }
      return true;
    };
    return await scan(0, size, '') && foundVideo && foundData;
  } finally {
    await handle.close();
  }
}

async function writeVideoFile(response: Response, type: string, temporary: string, signal: AbortSignal, limit = MAX_VIDEO_BYTES) {
  if (type && !['video/mp4', 'audio/mp4', 'video/webm', 'video/quicktime', 'application/octet-stream'].includes(type)) {
    await response.body?.cancel();
    throw new Error('返回的内容不是支持的视频文件');
  }
  let header = Buffer.alloc(0);
  const content = async function* () {
    for await (const chunk of mediaChunks(response, limit, '视频超过 512 MB')) {
      if (header.length < 12) header = Buffer.concat([header, chunk.subarray(0, 12 - header.length)]);
      yield chunk;
    }
  };
  await fs.promises.writeFile(temporary, content(), { signal });
  if (header.length < 12) throw new Error('视频文件不完整');
  if (header.toString('ascii', 4, 8) === 'ftyp') return type === 'video/quicktime' ? 'mov' : 'mp4';
  if (header.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  throw new Error('未识别到 MP4、MOV 或 WebM 文件');
}

type PlaybackOptions = {
  captured?: CapturedPlayback;
  approve?: ApproveMedia;
  hosts: string[];
  remux?: RemuxPlayback;
  checkWatermark?: (file: string) => Promise<boolean>;
  playerMedia?: PlayerMedia;
  progress?: (completed: number, total: number) => void;
};

async function savePlayerMedia(player: PlayerMedia, temporary: string, fetchMedia: MediaFetch, signal: AbortSignal,
  { hosts, remux, progress }: PlaybackOptions) {
  const { urls, seconds, width, height } = player;
  const cdns = [...PLAYER_CDNS.values()].flat().filter(domain => hosts.includes(domain));
  const single = cdns.includes('xhscdn.com') && urls.length === 1;
  if (!remux || (!single && urls.length !== 2) || urls.some(url => !isPlaybackUrl(cdns, url)) ||
      !Number.isFinite(seconds) || seconds <= 0 || !Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error('未能确认当前作品的音视频来源');
  }
  const files = urls.map((_, index) => `${temporary}.track${index}`);
  let remaining = MAX_VIDEO_BYTES;
  try {
    progress?.(0, files.length);
    for (const [index, url] of urls.entries()) {
      const response = await fetchPlayback(fetchMedia, url, signal);
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
      const format = await writeVideoFile(response, type, files[index], signal, remaining);
      if (format !== 'mp4') throw new Error('播放器返回的音视频轨道格式不正确');
      remaining -= (await fs.promises.stat(files[index])).size;
      progress?.(index + 1, files.length);
    }
    await remux(files[0], 'mov', temporary, { second: files[1], seconds, width, height });
  } finally {
    await Promise.all(files.map(file => fs.promises.rm(file, { force: true })));
  }
}

export async function saveCollectionVideo(url: string, base: string, fetchMedia: MediaFetch, options?: PlaybackOptions): Promise<string> {
  await fs.promises.mkdir(path.dirname(base), { recursive: true });
  const temporary = `${base}.part`;
  const signal = AbortSignal.timeout(120_000);
  try {
    let extension: string;
    const response = await fetchPlayback(fetchMedia, url, signal, options?.approve).catch(async error => {
      if (!(error instanceof UnreadableBlob) || !url.startsWith('blob:') || !options?.playerMedia) throw error;
      await savePlayerMedia(options.playerMedia, temporary, fetchMedia, signal, options);
      return null;
    });
    if (!response) extension = 'mp4';
    else {
      const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
      if (type.includes('mpegurl') || /\.m3u8(?:[?#]|$)/i.test(url)) {
        if (!options?.remux || !isPlaybackUrl(options.hosts, url, options.approve)) {
          await response.body?.cancel();
          throw new Error('当前播放清单无法合并为视频文件');
        }
        await saveHlsPlayback(response, url, options.hosts, temporary, fetchMedia, signal, options.remux, options.progress, options.approve, options.captured);
        extension = 'mp4';
      } else extension = await writeVideoFile(response, type, temporary, signal);
    }
    const { size } = await fs.promises.stat(temporary);
    if (size > MAX_VIDEO_BYTES) throw new Error('视频超过 512 MB');
    if (!await hasVideoTrack(temporary, size, extension === 'webm')) throw new Error('文件缺少视频轨道或视频数据不完整');
    if (await options?.checkWatermark?.(temporary)) {
      throw new Error('检测到小红书水印，未找到可保存的无水印版本');
    }
    const target = `${base}.${extension}`;
    try {
      await fs.promises.rename(temporary, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
      await fs.promises.copyFile(temporary, target);
    }
    return target;
  } finally {
    await fs.promises.rm(temporary, { force: true });
  }
}

export class VideoCollector {
  private readonly file: string;
  private readonly directory: string;
  private readonly legacyDirectory: string;
  private readonly registry: VideoPlatformRegistry;
  private readonly browser: CollectionBrowser;
  private readonly remux?: RemuxPlayback;
  private readonly checkXhsWatermark: (file: string) => Promise<boolean>;
  private readonly anchors = new Map<string, VideoCollectionAnchor>();
  private readonly searchResults = new Map<string, VideoSearchRow>();
  private readonly searchQueries = new Map<string, string>();
  private readonly previousIds = new Map<string, string>();
  private active = false;
  private picking = false;

  constructor(dataDir: string, registry: VideoPlatformRegistry, browser: CollectionBrowser, downloads = dataDir,
    remux?: RemuxPlayback, checkXhsWatermark = hasXhsWatermark) {
    this.file = path.join(dataDir, 'video-collection.json');
    this.legacyDirectory = path.join(dataDir, 'video-collection');
    this.directory = path.join(downloads, 'Super-Sydney', '视频采集');
    this.registry = registry;
    this.browser = browser;
    this.remux = remux;
    this.checkXhsWatermark = checkXhsWatermark;
  }

  list(): VideoCollectionItem[] {
    if (!fs.existsSync(this.file)) return [];
    const records: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (!Array.isArray(records)) throw new Error('采集记录格式不正确');
    return records.filter(item => item && /^[a-f0-9]{64}$/.test(item.id) && typeof item.url === 'string');
  }

  private savedPath(item: VideoCollectionItem | undefined, kind: 'video' | 'copy'): string {
    if (!item) return '';
    const saved = kind === 'video' ? item.videoPath : item.copyPath;
    if (!saved) return '';
    const parsed = path.parse(saved);
    if (!(kind === 'video' ? ['.mp4', '.mov', '.webm'] : ['.txt']).includes(parsed.ext)) return '';
    const legacy = parsed.dir === this.legacyDirectory && parsed.name === item.id;
    if (!legacy && (parsed.dir !== this.directory || !parsed.name.endsWith(`-${item.id.slice(0, 12)}`))) return '';
    if (!fs.existsSync(saved)) return '';
    return saved;
  }

  videoPath(id: string): string {
    const saved = this.savedPath(this.list().find(item => item.id === id), 'video');
    if (!saved) throw new Error('未找到已采集的视频文件');
    return saved;
  }

  copyPath(id: string): string {
    const saved = this.savedPath(this.list().find(item => item.id === id), 'copy');
    if (!saved) throw new Error('未找到已采集的文案文件');
    return saved;
  }

  private fileBase(item: VideoCollectionItem, replacement = false): string {
    const saved = this.savedPath(item, 'video') || this.savedPath(item, 'copy');
    if (saved) return saved.slice(0, -path.extname(saved).length);
    const name = `${item.platformLabel}-${item.title}`.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    return path.join(this.directory, `${name}${replacement ? `-另存${Date.now()}` : ''}-${item.id.slice(0, 12)}`);
  }

  private writeCopy(item: VideoCollectionItem, base: string, title = item.title): void {
    if (!item.copyText) item.copyText = cleanText(item.description, 400);
    if (!item.copyText && item.platform === 'douyin') {
      item.copyText = douyinTitleText(title);
      if (item.copyText) item.copySource = 'title';
    }
    if (!item.copyText) throw new Error('未读到作品文案');
    const target = `${base}.txt`;
    writeFileAtomic(target, `${item.copyText}\n`);
    item.copyPath = target;
  }

  saveCopy(id: string): VideoCollectionItem {
    this.requireIdle();
    const records = this.list();
    const item = records.find(record => record.id === id);
    if (!item) throw new Error('未找到采集记录');
    if (this.savedPath(item, 'copy')) return item;
    this.writeCopy(item, this.fileBase(item));
    item.error = item.error.replace(/^(?:未读到作品文案|文案写入失败，[^。]*)。?/, '');
    if (this.savedPath(item, 'video')) item.status = 'collected';
    writeFileAtomic(this.file, JSON.stringify(records, null, 2));
    return item;
  }

  requireIdle(): void {
    if (this.active) throw new Error('正在处理采集任务，请稍后再试');
  }

  clear(platform: string): void {
    this.searchQueries.delete(platform);
    for (const [id, anchor] of this.anchors) if (anchor.platform === platform) this.anchors.delete(id);
    for (const [id, row] of this.searchResults) if (row.platform === platform) this.searchResults.delete(id);
  }

  selection(): VideoCollectionAnchor[] {
    return [...this.anchors.values()];
  }

  searchRows(ids: string[]): VideoSearchRow[] {
    if (!Array.isArray(ids) || !ids.length || ids.length > 60) throw new Error('每次请勾选 1–60 条作品');
    return [...new Set(ids)].map(id => {
      const row = this.searchResults.get(id);
      if (!row) throw new Error('搜索结果已失效，请重新搜索');
      return row;
    });
  }

  private refreshPreviousIds(): void {
    this.previousIds.clear();
    const platforms = new Map(this.registry.list().map(config => [config.id, config]));
    for (const item of this.list()) {
      const config = platforms.get(item.platform);
      const key = config && videoAnchor(config, item)?.id;
      if (key && key !== item.id && !this.previousIds.has(key)) this.previousIds.set(key, item.id);
    }
  }

  setPicker(enabled: boolean): void {
    this.requireIdle();
    if (enabled && !this.picking) this.refreshPreviousIds();
    this.picking = enabled === true;
  }

  pickerState(platform: string): VideoPickerState | null {
    if (!this.picking || this.active) return null;
    const config = this.registry.get(platform);
    return {
      platform, hosts: config.hosts, custom: !config.builtin,
      selected: this.selection().filter(item => item.platform === platform).map(item => selectionKey(platform, item.url, item.playerKey)),
      remaining: 60 - this.anchors.size
    };
  }

  toggle(platform: string, card: Partial<VideoCollectionAnchor>): void {
    if (!this.picking || this.active) return;
    const anchor = videoAnchor(this.registry.get(platform), card);
    if (!anchor) return;
    anchor.id = this.previousIds.get(anchor.id) ?? anchor.id;
    if (!this.anchors.delete(anchor.id) && this.anchors.size < 60) this.anchors.set(anchor.id, anchor);
  }

  remove(ids: string[]): void {
    this.requireIdle();
    if (!Array.isArray(ids)) throw new Error('请指定要移除的锚点');
    for (const id of ids) this.anchors.delete(id);
  }

  private platforms(input: string[]) {
    if (!Array.isArray(input) || !input.length) throw new Error('请先选择平台');
    return [...new Set(input)].map(id => this.registry.get(id));
  }

  async search(platforms: string[], query: string, readCurrent = false): Promise<VideoSearchResult[]> {
    this.requireIdle();
    const keyword = cleanText(query, 121);
    if (!keyword || keyword.length > 120) throw new Error('请输入 1–120 个字符的关键词');
    const targets = this.platforms(platforms);
    if (readCurrent) {
      if (targets.length !== 1 || this.searchQueries.get(targets[0].id) !== keyword) throw new Error('搜索结果已失效，请重新搜索');
    } else {
      this.refreshPreviousIds();
      this.searchResults.clear();
      this.searchQueries.clear();
      for (const target of targets) this.searchQueries.set(target.id, keyword);
    }
    this.active = true;
    try {
      return await Promise.all(targets.map(async config => {
        try {
          const cards = await this.browser.search(config.id, keyword, readCurrent);
          const rows: VideoSearchRow[] = [];
          for (const card of cards) {
            const anchor = videoAnchor(config, card);
            if (!anchor) continue;
            anchor.id = this.previousIds.get(anchor.id) ?? anchor.id;
            if (this.searchResults.has(anchor.id)) continue;
            const row = { ...anchor, stats: card.stats };
            this.searchResults.set(row.id, row);
            rows.push(row);
          }
          return { platform: config.id, error: '', rows };
        } catch (error) {
          return { platform: config.id, error: errorText(error), rows: [] };
        }
      }));
    } finally {
      this.active = false;
    }
  }

  async collect(ids: string[], report: (progress: VideoCollectionProgress) => void, source: 'anchors' | 'results' = 'anchors'): Promise<VideoCollectionItem[]> {
    this.requireIdle();
    if (source === 'results') return this.collectWorks(this.searchRows(ids), report);
    if (!Array.isArray(ids) || !ids.length || ids.length > 60) throw new Error('每次请勾选 1–60 条作品');
    const selected = [...new Set(ids)].map(id => {
      const item = this.anchors.get(id);
      if (!item) throw new Error('锚点已失效，请重新锚定并确认选择');
      return item;
    });
    return this.collectWorks(selected, report);
  }

  async retry(id: string, report: (progress: VideoCollectionProgress) => void): Promise<VideoCollectionItem[]> {
    this.requireIdle();
    const item = this.list().find(record => record.id === id);
    if (!item) throw new Error('未找到采集记录');
    const anchor = videoAnchor(this.registry.get(item.platform), item);
    if (!anchor) throw new Error('作品地址已失效，请重新锚定');
    return this.collectWorks([{ ...anchor, id }], report);
  }

  private async collectWorks(selected: VideoCollectionAnchor[], report: (progress: VideoCollectionProgress) => void) {
    this.active = true;
    try {
      let records = this.list();
      const blocked = new Map<string, string>();
      const declined = new Set<string>();
      const results: VideoCollectionItem[] = [];
      for (const anchor of selected) {
        const progress = { index: results.length + 1, total: selected.length, title: anchor.title };
        report(progress);
        const previous = records.find(item => item.id === anchor.id);
        const item = await this.readSelection(anchor, blocked, declined, previous, (completed, total) =>
          report({ ...progress, segments: { completed, total } }));
        results.push(item);
        if (previous && item.status === 'failed' && (this.savedPath(previous, 'video') || this.savedPath(previous, 'copy'))) continue;
        records = [item, ...records.filter(record => record.id !== item.id)];
        writeFileAtomic(this.file, JSON.stringify(records, null, 2));
      }
      return results;
    } finally {
      this.active = false;
    }
  }

  private async readSelection(anchor: VideoCollectionAnchor, blocked: Map<string, string>, declined: Set<string>, previous: VideoCollectionItem | undefined,
    progress: PlaybackOptions['progress']) {
    const config = this.registry.get(anchor.platform);
    const item: VideoCollectionItem = {
      ...anchor, collectedAt: new Date().toISOString(), copyText: '',
      status: 'failed', videoPath: '', error: ''
    };
    try {
      if (blocked.has(config.id)) throw new Error(blocked.get(config.id));
      const post = xPostUrl(anchor.url);
      const { ready, script } = post ? xDetailScripts(post) : anchor.playerKey
        ? webPlayerScripts(anchor.playerKey) : videoDetailScripts(config.id, false, !config.builtin);
      await this.browser.inspectCollection(config.id, anchor.url, ready, script, 15_000,
        async (finalUrl, data, fetchMedia) => {
          if (data?.barrier) {
            const reason = cleanText(data.barrier, 120);
            blocked.set(config.id, reason);
            throw new Error(reason);
          }
          if (post) {
            // A live timeline can contain several posts. Only accept the selected article on X.
            if (!isXPage(finalUrl) || data.postUrl !== post) throw new Error('未找到所选 X 视频，请打开原帖并播放后重试');
          } else if (!matchesSelectedWork(config, anchor.url, finalUrl)) {
            throw new Error('详情页与所选作品不一致，请打开原作后重新锚定');
          }
          if (anchor.playerKey && data.playerKey !== anchor.playerKey) throw new Error('所选视频已切换或播放地址已更新，请在原网页重新锚定');
          const title = config.id === 'douyin' ? douyinTitleText(data.title) : cleanText(data.title, 180);
          item.title = title.slice(0, 180) || anchor.title;
          item.author = cleanText(data.author, 80) || anchor.author;
          item.metrics = cleanText(data.metrics, 120) || anchor.metrics;
          item.copyText = cleanText(data.copyText, 12000) || (previous?.copySource !== 'title' && previous?.copyText) || '';
          const checkWatermark = config.id === 'xiaohongshu' ? this.checkXhsWatermark : undefined;
          const cached = this.savedPath(previous, 'video');
          const replacement = Boolean(cached && checkWatermark && await checkWatermark(cached));
          item.videoPath = replacement ? '' : cached;
          item.copyPath = replacement ? undefined : this.savedPath(previous, 'copy');
          const base = this.fileBase(item, replacement);
          const errors: string[] = [];
          if (!item.videoPath) {
            let reason = cleanText(data.mediaError, 120) || (post ? '未读到该 X 视频的可用播放源，请打开原帖并播放后重试' : '未找到可读取的播放源，可以打开原作核对后重试');
            const playerHosts = PLAYER_CDNS.get(config.id);
            const hosts = post ? ['video.twimg.com'] : [...config.hosts, ...(playerHosts ?? []), ...(EXTRA_MEDIA_HOSTS.get(config.id) ?? [])];
            const playerMedia = playerHosts ? data.playerMedia : undefined;
            const approve: ApproveMedia | undefined = config.builtin || post ? undefined : async host => {
              if (isPlatformUrl(config, `https://${host}/`) || this.registry.get(config.id).mediaHosts?.includes(host)) return true;
              const key = `${config.id}/${host}`;
              if (declined.has(key)) return false;
              if (!await this.browser.confirmMediaHost?.(config.id, host)) {
                declined.add(key);
                return false;
              }
              this.registry.rememberMediaHost(config.id, host);
              return true;
            };
            const media = data.mediaError ? [] : mediaUrls(config.id, hosts, data.media, finalUrl, approve);
            const seconds = data.seconds ?? 0;
            const manifests = data.mediaError || !(seconds > 0) ? [] :
              mediaUrls(config.id, hosts, data.manifests, finalUrl, approve).filter(url => !media.includes(url));
            for (const url of [...media, ...manifests]) {
              try {
                item.videoPath = await saveCollectionVideo(url, base, fetchMedia, {
                  hosts, remux: this.remux, progress, playerMedia, checkWatermark, approve,
                  captured: manifests.includes(url) ? { seconds, single: data.manifests?.length === 1 } : undefined
                });
                break;
              } catch (error) {
                reason = errorText(error);
                if (error instanceof RestrictedPlayback) break;
              }
            }
            if (!item.videoPath && replacement) throw new Error(`${reason}。原文件已保留`);
            if (!item.videoPath) errors.push(reason);
          }
          try { this.writeCopy(item, base, title || previous?.copyText || anchor.title); } catch (error) {
            errors.unshift(item.copyText ? `文案写入失败，${errorText(error)}` : errorText(error));
          }
          item.status = !item.videoPath ? 'video-unavailable' : errors.length ? 'copy-unavailable' : 'collected';
          item.error = errors.join('。');
        }, previous?.status === 'video-unavailable');
    } catch (error) {
      item.error = errorText(error);
    }
    return item;
  }
}
