import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  VideoPlatformConfigInput,
  VideoPlatformConfigView,
  VideoPublishPlatform
} from '../shared.ts';
import { writeFileAtomic } from './atomic-file.ts';

export type VideoPublisherConfig = VideoPlatformConfigView & {
  partition: string;
  titleSelectors: string[];
  bodySelectors: string[];
  fileSelectors: string[];
  prepareUploadScript?: string;
};

const COMMON_FILE_SELECTORS = [
  'input[type="file"][accept*="video"]',
  'input[type="file"][accept*=".mp4"]',
  'input[type="file"]'
];

export const VIDEO_PUBLISHER_CONFIGS: Record<VideoPublishPlatform, VideoPublisherConfig> = {
  douyin: {
    id: 'douyin',
    label: '抖音',
    builtin: true,
    partition: 'persist:sydney-douyin',
    home: 'https://www.douyin.com/',
    creator: 'https://creator.douyin.com/',
    upload: 'https://creator.douyin.com/creator-micro/content/upload',
    searchUrlTemplate: 'https://www.douyin.com/search/{query}',
    hosts: ['douyin.com', 'douyincdn.com', 'byteimg.com'],
    titleSelectors: ['input[placeholder*="作品标题"]', 'input[placeholder*="标题"]'],
    bodySelectors: ['[contenteditable="true"]', 'textarea[placeholder*="描述"]', 'textarea'],
    fileSelectors: COMMON_FILE_SELECTORS
  },
  shipinhao: {
    id: 'shipinhao',
    label: '微信视频号',
    builtin: true,
    partition: 'persist:sydney-video-publish-shipinhao',
    home: 'https://channels.weixin.qq.com/',
    creator: 'https://channels.weixin.qq.com/platform',
    upload: 'https://channels.weixin.qq.com/platform/post/create',
    searchUrlTemplate: 'https://channels.weixin.qq.com/platform/search?keyword={query}',
    hosts: ['weixin.qq.com', 'wechat.com', 'qpic.cn'],
    titleSelectors: ['input[placeholder*="标题"]', 'input[placeholder*="作品名称"]'],
    bodySelectors: ['textarea[placeholder*="描述"]', '[contenteditable="true"]', 'textarea'],
    fileSelectors: COMMON_FILE_SELECTORS,
    prepareUploadScript: clickVisibleTextScript(['上传视频'])
  },
  xiaohongshu: {
    id: 'xiaohongshu',
    label: '小红书',
    builtin: true,
    partition: 'persist:sydney-video-publish-xiaohongshu',
    home: 'https://www.xiaohongshu.com/explore',
    creator: 'https://creator.xiaohongshu.com/',
    upload: 'https://creator.xiaohongshu.com/publish/publish?source=official',
    searchUrlTemplate: 'https://www.xiaohongshu.com/search_result?keyword={query}',
    hosts: ['xiaohongshu.com'],
    titleSelectors: ['input[placeholder*="填写标题"]', 'input[placeholder*="标题"]'],
    bodySelectors: ['.tiptap.ProseMirror[contenteditable="true"]', '.ProseMirror[contenteditable="true"]', '[contenteditable="true"]', 'textarea'],
    fileSelectors: COMMON_FILE_SELECTORS,
    prepareUploadScript: clickVisibleTextScript(['上传视频'])
  },
  bilibili: {
    id: 'bilibili',
    label: 'B 站',
    builtin: true,
    partition: 'persist:sydney-video-publish-bilibili',
    home: 'https://www.bilibili.com/',
    creator: 'https://member.bilibili.com/platform/home',
    upload: 'https://member.bilibili.com/platform/upload/video/frame',
    searchUrlTemplate: 'https://search.bilibili.com/all?keyword={query}',
    hosts: ['bilibili.com', 'bilivideo.com', 'hdslb.com'],
    titleSelectors: ['input[placeholder*="标题"]', '.video-title input', 'input.input-val'],
    bodySelectors: ['textarea[placeholder*="简介"]', 'textarea[placeholder*="描述"]', '.ql-editor[contenteditable="true"]', '[contenteditable="true"]', 'textarea'],
    fileSelectors: COMMON_FILE_SELECTORS
  }
};

const CONFIG_FILE = 'video-platforms.json';
const MAX_CUSTOM_PLATFORMS = 30;

export class VideoPlatformRegistry {
  private custom: VideoPublisherConfig[] | null = null;
  private readonly file: string;

  constructor(dataDir: string) {
    this.file = path.join(dataDir, CONFIG_FILE);
  }

  list(): VideoPublisherConfig[] {
    return [...Object.values(VIDEO_PUBLISHER_CONFIGS), ...this.readCustom()];
  }

  views(): VideoPlatformConfigView[] {
    return this.list().map(platformConfigView);
  }

  get(id: string): VideoPublisherConfig {
    const config = this.list().find(item => item.id === id);
    if (!config) throw new Error('未知的视频平台');
    return config;
  }

  save(input: VideoPlatformConfigInput): VideoPlatformConfigView {
    const config = customConfig({ ...input, id: input.id ?? `custom-${randomUUID()}` });
    const existing = this.readCustom();
    const editing = existing.some(item => item.id === config.id);
    if (!editing && existing.length >= MAX_CUSTOM_PLATFORMS) throw new Error(`自定义平台最多 ${MAX_CUSTOM_PLATFORMS} 个`);
    this.writeCustom(editing ? existing.map(item => item.id === config.id ? config : item) : [...existing, config]);
    return platformConfigView(config);
  }

  remove(id: string): void {
    if (this.get(id).builtin) throw new Error('内置平台不能删除');
    this.writeCustom(this.readCustom().filter(item => item.id !== id));
  }

  private readCustom(): VideoPublisherConfig[] {
    if (this.custom) return this.custom;
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const valid = new Map<string, VideoPublisherConfig>();
      if (Array.isArray(raw)) for (const row of raw) {
        try {
          const config = customConfig(row);
          valid.set(config.id, config);
          if (valid.size >= MAX_CUSTOM_PLATFORMS) break;
        } catch { continue; }
      }
      this.custom = [...valid.values()];
    } catch {
      this.custom = [];
    }
    return this.custom;
  }

  private writeCustom(next: VideoPublisherConfig[]): void {
    writeFileAtomic(this.file, JSON.stringify(next.map(platformConfigView), null, 2));
    this.custom = next;
  }
}

export function platformConfigView(config: VideoPublisherConfig): VideoPlatformConfigView {
  return {
    id: config.id,
    label: config.label,
    home: config.home,
    creator: config.creator,
    upload: config.upload,
    searchUrlTemplate: config.searchUrlTemplate,
    hosts: [...config.hosts],
    builtin: config.builtin
  };
}

function customConfig(input: VideoPlatformConfigInput): VideoPublisherConfig {
  const id = input.id;
  if (!id || !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(id)) throw new Error('平台 ID 无效');
  if (Object.hasOwn(VIDEO_PUBLISHER_CONFIGS, id)) throw new Error('不能覆盖内置平台');
  const label = String(input.label ?? '').trim().slice(0, 40);
  if (!label) throw new Error('请填写平台名称');
  const home = normalizeHttpsUrl(input.home, '平台首页');
  const creator = normalizeHttpsUrl(input.creator || home, '创作者中心');
  const upload = normalizeHttpsUrl(input.upload || creator, '发布页面');
  const searchUrlTemplate = normalizeSearchTemplate(input.searchUrlTemplate || '');
  const hosts = new Set([home, creator, upload, searchUrlTemplate].filter(Boolean).map(value => new URL(value).hostname));
  for (const value of input.hosts ?? []) {
    const domain = value.trim().toLowerCase();
    if (!domain) continue;
    if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(domain)) throw new Error('额外域名请填写纯域名，如 example.com');
    hosts.add(domain);
  }
  if (hosts.size > 12) throw new Error('每个平台最多允许 12 个域名');
  return {
    id, label, home, creator, upload, searchUrlTemplate, hosts: [...hosts], builtin: false,
    partition: `persist:sydney-video-publish-${id}`,
    titleSelectors: [], bodySelectors: [], fileSelectors: []
  };
}

function normalizeHttpsUrl(raw: unknown, label: string): string {
  const value = String(raw ?? '').trim();
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(`${label}网址格式不正确`); }
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error(`${label}只支持不含账号密码的 https 地址`);
  return url.href;
}

function normalizeSearchTemplate(raw: string): string {
  const value = String(raw).trim();
  if (!value) return '';
  if (value.split('{query}').length !== 2 || !/^https:\/\/[^/?#{}]+[/?#]/i.test(value)) {
    throw new Error('搜索地址必须在域名后包含一个 {query}');
  }
  normalizeHttpsUrl(value.replace('{query}', 'test'), '搜索地址');
  return value;
}

export function isPlatformUrl(config: VideoPlatformConfigView, value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password &&
      config.hosts.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

export function platformSearchUrl(config: VideoPlatformConfigView, query: string): string {
  const keyword = query.trim();
  if (!keyword || keyword.length > 120) throw new Error('请输入 1–120 个字符的关键词');
  if (!config.searchUrlTemplate) throw new Error(`${config.label}未设置搜索地址，请在网页内搜索`);
  const url = config.searchUrlTemplate.replace('{query}', encodeURIComponent(keyword));
  if (!isPlatformUrl(config, url)) throw new Error('搜索地址不属于所选平台');
  return url;
}

function clickVisibleTextScript(labels: string[]): string {
  return `(() => {
    const wanted = ${JSON.stringify(labels.map(label => label.replace(/\s+/g, '')))};
    const normalize = value => String(value || '').replace(/\\s+/g, '');
    const visible = element => { const rect = element.getBoundingClientRect(); const style = getComputedStyle(element); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'; };
    const target = Array.from(document.querySelectorAll('button, [role="button"], [role="tab"]')).find(element => visible(element) && wanted.includes(normalize(element.innerText || element.textContent)));
    if (!target) return false;
    target.click();
    return true;
  })()`;
}
