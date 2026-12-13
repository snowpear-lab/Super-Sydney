import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type {
  VideoCollectionAnchor, VideoCollectionBatch, VideoCollectionItem, VideoCollectionProgress, VideoPlatformConfigView
} from '../shared.ts';
import { writeFileAtomic } from './atomic-file.ts';
import { isPlatformUrl, type VideoPlatformRegistry } from './video-platforms.ts';
import {
  cleanText, matchesSelectedWork, videoAnchors, VIDEO_ANCHOR_SCRIPT, VIDEO_DETAIL_READY, VIDEO_DETAIL_SCRIPT, type CollectionPage
} from './video-collection-dom.ts';

type CollectionBrowser = {
  search(platform: string, query: string): void;
  readPage<T>(platform: string, script: string): Promise<{ url: string; data: T }>;
  inspectCreatorDom<T>(platform: string, url: string, ready: string, script: string, timeout: number): Promise<{ finalUrl: string; data: T }>;
};

type MediaFetch = (url: string, options: RequestInit, platform?: string) => Promise<Response>;
const MAX_VIDEO_BYTES = 512 * 1024 * 1024;
const MEDIA_HOSTS = new Map([
  ['douyin', ['douyinvod.com', 'douyincdn.com', 'bytecdn.cn']],
  ['shipinhao', ['finder.video.qq.com', 'video.qq.com']],
  ['xiaohongshu', ['xhscdn.com']],
  ['bilibili', ['bilivideo.cn', 'bilivideo.com']]
]);

function mediaUrl(config: VideoPlatformConfigView, media: unknown): string {
  const hosts = [...config.hosts, ...(MEDIA_HOSTS.get(config.id) ?? [])];
  return Array.isArray(media) ? media.find(value => typeof value === 'string' && value.length <= 8192 &&
    isPlatformUrl({ ...config, hosts }, value) && !/\.(m3u8|mpd)(\?|$)/i.test(value)) ?? '' : '';
}

export async function saveCollectionVideo(url: string, base: string, fetchMedia: MediaFetch): Promise<string> {
  const signal = AbortSignal.timeout(120_000);
  const response = await fetchMedia(url, { signal, credentials: 'include', redirect: 'error' });
  if (!response.ok || !response.body || response.status === 206) throw new Error(`无法获取完整视频（HTTP ${response.status}）`);
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const length = Number(response.headers.get('content-length'));
  if (length > MAX_VIDEO_BYTES || (type && !['video/mp4', 'video/webm', 'video/quicktime', 'application/octet-stream'].includes(type))) {
    await response.body.cancel();
    throw new Error(length > MAX_VIDEO_BYTES ? '视频超过 512 MB' : '返回的内容不是支持的视频文件');
  }
  await fs.promises.mkdir(path.dirname(base), { recursive: true });
  const temporary = `${base}.part`;
  let size = 0;
  let header = Buffer.alloc(0);
  try {
    await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), async function* (source) {
      for await (const chunk of source) {
        size += chunk.length;
        if (size > MAX_VIDEO_BYTES) throw new Error('视频超过 512 MB');
        if (header.length < 12) header = Buffer.concat([header, chunk.subarray(0, 12 - header.length)]);
        yield chunk;
      }
    }, fs.createWriteStream(temporary), { signal });
    if (size < 12 || (length && length !== size)) throw new Error('视频文件不完整');
    const extension = header.toString('ascii', 4, 8) === 'ftyp' ? (type === 'video/quicktime' ? 'mov' : 'mp4')
      : header.readUInt32BE(0) === 0x1a45dfa3 ? 'webm' : '';
    if (!extension) throw new Error('未识别到 MP4、MOV 或 WebM 文件');
    const target = `${base}.${extension}`;
    await fs.promises.rename(temporary, target);
    return target;
  } finally {
    await fs.promises.rm(temporary, { force: true });
  }
}

export class VideoCollector {
  private readonly file: string;
  private readonly directory: string;
  private readonly registry: VideoPlatformRegistry;
  private readonly browser: CollectionBrowser;
  private readonly fetchMedia: MediaFetch;
  private readonly anchors = new Map<string, VideoCollectionAnchor>();
  private active = false;

  constructor(dataDir: string, registry: VideoPlatformRegistry, browser: CollectionBrowser, fetchMedia: MediaFetch) {
    this.file = path.join(dataDir, 'video-collection.json');
    this.directory = path.join(dataDir, 'video-collection');
    this.registry = registry;
    this.browser = browser;
    this.fetchMedia = fetchMedia;
  }

  list(): VideoCollectionItem[] {
    if (!fs.existsSync(this.file)) return [];
    const records: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (!Array.isArray(records)) throw new Error('采集记录格式不正确');
    return records.filter(item => item && /^[a-f0-9]{64}$/.test(item.id) && typeof item.url === 'string');
  }

  videoPath(id: string): string {
    const saved = this.list().find(item => item.id === id)?.videoPath;
    if (!saved || !['mp4', 'mov', 'webm'].some(ext => saved === path.join(this.directory, `${id}.${ext}`)) ||
        !fs.existsSync(saved)) throw new Error('未找到已采集的视频文件');
    return saved;
  }

  requireIdle(): void {
    if (this.active) throw new Error('正在处理采集任务，请稍后再试');
  }

  clear(platform: string): void {
    for (const [id, anchor] of this.anchors) if (anchor.platform === platform) this.anchors.delete(id);
  }

  private platforms(input: string[]) {
    if (!Array.isArray(input) || !input.length) throw new Error('请先选择平台');
    return [...new Set(input)].map(id => this.registry.get(id));
  }

  search(platforms: string[], query: string): void {
    this.requireIdle();
    const targets = this.platforms(platforms);
    if (targets.some(config => !config.searchUrlTemplate)) throw new Error('请先设置平台搜索地址');
    for (const config of targets) {
      this.browser.search(config.id, query);
      this.clear(config.id);
    }
  }

  async anchor(platforms: string[]): Promise<VideoCollectionBatch> {
    this.requireIdle();
    const targets = this.platforms(platforms);
    this.active = true;
    try {
      const warnings: string[] = [];
      const groups = await Promise.all(targets.map(async config => {
        this.clear(config.id);
        try {
          const { data, url } = await this.browser.readPage<CollectionPage>(config.id, VIDEO_ANCHOR_SCRIPT);
          if (!isPlatformUrl(config, url)) throw new Error('当前地址不属于该平台');
          const anchors = videoAnchors(config, data);
          if (!anchors.length) throw new Error('未识别到作品，请打开视频详情后再锚定');
          for (const item of anchors) this.anchors.set(item.id, item);
          return anchors;
        } catch (error) {
          warnings.push(`${config.label} · ${error instanceof Error ? error.message : String(error)}`);
          return [];
        }
      }));
      return { anchors: groups.flat(), warnings };
    } finally {
      this.active = false;
    }
  }

  async collect(ids: string[], report: (progress: VideoCollectionProgress) => void): Promise<VideoCollectionItem[]> {
    this.requireIdle();
    if (!Array.isArray(ids) || !ids.length || ids.length > 60) throw new Error('每次请勾选 1–60 条作品');
    const selected = [...new Set(ids)].map(id => {
      const item = this.anchors.get(id);
      if (!item) throw new Error('锚点已失效，请重新锚定并确认选择');
      return item;
    });
    this.active = true;
    try {
      let records = this.list();
      const blocked = new Map<string, string>();
      const results: VideoCollectionItem[] = [];
      for (const anchor of selected) {
        report({ index: results.length + 1, total: selected.length, title: anchor.title });
        const previous = records.find(item => item.id === anchor.id);
        const item = await this.readSelection(anchor, blocked, previous);
        results.push(item);
        if (previous?.status === 'collected' && item.status !== 'collected' && fs.existsSync(previous.videoPath)) continue;
        records = [item, ...records.filter(record => record.id !== item.id)];
        writeFileAtomic(this.file, JSON.stringify(records, null, 2));
      }
      return results;
    } finally {
      this.active = false;
    }
  }

  private async readSelection(anchor: VideoCollectionAnchor, blocked: Map<string, string>, previous?: VideoCollectionItem) {
    const config = this.registry.get(anchor.platform);
    const item: VideoCollectionItem = {
      ...anchor, collectedAt: new Date().toISOString(), copyText: anchor.description,
      status: 'failed', videoPath: '', error: ''
    };
    try {
      if (blocked.has(config.id)) throw new Error(blocked.get(config.id));
      const { finalUrl, data } = await this.browser.inspectCreatorDom<CollectionPage>(
        config.id, anchor.url, VIDEO_DETAIL_READY, VIDEO_DETAIL_SCRIPT, 6500
      );
      if (data?.barrier) {
        const reason = cleanText(data.barrier, 120);
        blocked.set(config.id, reason);
        throw new Error(reason);
      }
      if (!matchesSelectedWork(config, anchor.url, finalUrl)) throw new Error('详情页与所选作品不一致，请打开原作后重新锚定');
      item.title = cleanText(data.title, 180) || anchor.title;
      item.author = cleanText(data.author, 80) || anchor.author;
      item.metrics = cleanText(data.metrics, 120) || anchor.metrics;
      item.copyText = cleanText(data.copyText, 12000) || anchor.description;
      item.status = 'video-unavailable';
      const url = mediaUrl(config, data.media);
      if (previous?.videoPath && fs.existsSync(previous.videoPath)) item.videoPath = this.videoPath(anchor.id);
      else if (url) item.videoPath = await saveCollectionVideo(
        url, path.join(this.directory, anchor.id),
        (media, options) => this.fetchMedia(media, {
          ...options,
          headers: { ...(options.headers ?? {}), Referer: anchor.url }
        }, config.id)
      );
      else throw new Error('网页未提供可保存的视频直链，已保留来源和可读取的文字');
      item.status = 'collected';
    } catch (error) {
      item.error = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    }
    return item;
  }
}
