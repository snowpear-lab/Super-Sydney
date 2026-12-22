import fs from 'node:fs';
import { Readable } from 'node:stream';
import { isPlatformUrl } from './video-work-url.ts';
import { isMediaHost } from './video-platforms.ts';
import type { PlayerMedia } from './video-collection-dom.ts';

export type MediaFetch = (url: string, options: RequestInit) => Promise<Response>;
/** 从网络层捕获的清单没有页面声明归属，要用播放器时长核对。 */
export type CapturedPlayback = { seconds: number; single: boolean };
export type PlayerFiles = Omit<PlayerMedia, 'urls'> & { second?: string };
export type RemuxPlayback = (source: string, format: 'mov' | 'mpegts', target: string, player?: PlayerFiles) => Promise<void>;
export const MAX_VIDEO_BYTES = 512 * 1024 * 1024;
const MAX_PLAYLIST_BYTES = 1024 * 1024;
const MAX_SEGMENTS = 2048;

export class RestrictedPlayback extends Error {}
export class UnreadableBlob extends Error {}

export type ApproveMedia = (host: string) => Promise<boolean>;

export function isPlaybackUrl(hosts: string[], value: string, approve?: ApproveMedia): boolean {
  if (value.length > 8192 || !URL.canParse(value)) return false;
  const url = new URL(value);
  if (!isPlatformUrl({ hosts }, value) && !(approve && url.protocol === 'https:' && !url.port &&
      !url.username && !url.password && isMediaHost(url.hostname))) return false;
  return !/\/(?:download|download_video|video_download)(?:[/.]|$)|\.mpd$/i.test(url.pathname) &&
    !url.searchParams.has('download');
}

export async function fetchPlayback(fetchMedia: MediaFetch, url: string, signal: AbortSignal, approve?: ApproveMedia): Promise<Response> {
  if (approve && !url.startsWith('blob:') && !await approve(new URL(url).hostname)) {
    throw new RestrictedPlayback('未允许此媒体域名，已停止下载');
  }
  const response = await fetchMedia(url, { signal, credentials: 'omit', redirect: 'error' });
  const range = response.headers.get('content-range')?.match(/^bytes 0-(\d+)\/(\d+)$/i);
  const fullRange = range && Number(range[1]) + 1 === Number(range[2]);
  if (!response.ok || !response.body || (response.status === 206 && !fullRange)) {
    await response.body?.cancel();
    if ([401, 403, 429].includes(response.status)) {
      const action = response.status === 429 ? '请稍后重试' : '请打开原作确认可播放，再点「重试此条」获取新地址';
      throw new RestrictedPlayback(`播放源限制访问（HTTP ${response.status}），${action}`);
    }
    throw new Error(`无法获取完整媒体（HTTP ${response.status}）`);
  }
  return response;
}

function mediaLength(response: Response): number {
  const range = response.headers.get('content-range')?.match(/^bytes 0-\d+\/(\d+)$/i);
  return Number(range?.[1] ?? response.headers.get('content-length'));
}

export async function* mediaChunks(response: Response, limit: number, message: string) {
  const length = mediaLength(response);
  if (!response.body || length > limit) {
    await response.body?.cancel();
    throw new Error(message);
  }
  let size = 0;
  for await (const chunk of Readable.fromWeb(response.body as import('node:stream/web').ReadableStream)) {
    size += chunk.length;
    if (size > limit) throw new Error(message);
    yield chunk as Buffer;
  }
  if (!size || (length && length !== size)) throw new Error('媒体文件或播放清单不完整');
}

async function readPlaylist(response: Response, base: string, hosts: string[], approve?: ApproveMedia) {
  const parts: Buffer[] = [];
  for await (const chunk of mediaChunks(response, MAX_PLAYLIST_BYTES, '播放清单过大')) parts.push(chunk);
  const lines = Buffer.concat(parts).toString('utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines[0] !== '#EXTM3U') throw new Error('未识别到有效的点播清单');
  const xMedia = base.match(/^https:\/\/video\.twimg\.com\/(?:ext_tw_video|amplify_video)\/\d+\//)?.[0];
  const resolve = (value: string) => {
    const url = new URL(value, base).href;
    if (!isPlaybackUrl(hosts, url, approve)) throw new Error('播放清单含未允许的媒体地址');
    if (xMedia && !url.startsWith(xMedia)) throw new RestrictedPlayback('播放清单包含其他作品的媒体');
    return url;
  };
  const variants: { url: string; bandwidth: number; audio?: string; width?: number; height?: number }[] = [];
  const audioGroups = new Map<string, string>();
  for (const line of lines) {
    if (!line.startsWith('#EXT-X-MEDIA:') || !/[:,]TYPE=AUDIO(?:,|$)/.test(line)) continue;
    const group = line.match(/\bGROUP-ID="([^"]+)"/)?.[1];
    const uri = line.match(/\bURI="([^"]+)"/)?.[1];
    if (group && uri && (!audioGroups.has(group) || line.includes('DEFAULT=YES'))) audioGroups.set(group, uri);
  }
  const segments: string[] = [];
  let seconds = 0;
  let init = '';
  let variant = '';
  let pending = false;
  for (const line of lines) {
    if (/^#EXT-X-(?:SESSION-)?KEY(?::|$)/i.test(line) && line !== '#EXT-X-KEY:METHOD=NONE') {
      throw new RestrictedPlayback('播放清单已加密，无法采集视频');
    }
    if (/^#EXT-X-(?:BYTERANGE|DISCONTINUITY|GAP|I-FRAMES-ONLY|PART)(?::|$)/.test(line)) {
      throw new Error('暂不支持该点播分片格式');
    }
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      variant = line;
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const uri = line.match(/\bURI="([^"]+)"/)?.[1];
      if (!uri || init || segments.length || line.includes('BYTERANGE=')) throw new Error('暂不支持该初始化分片');
      init = resolve(uri);
    } else if (line.startsWith('#EXTINF:')) {
      if (pending) throw new Error('点播清单缺少分片地址');
      seconds += Number(line.slice(8).split(',')[0]);
      pending = true;
    } else if (!line.startsWith('#')) {
      if (variant) {
        const bandwidth = Number(variant.match(/[:,]BANDWIDTH=(\d+)/)?.[1] || 0);
        const group = variant.match(/\bAUDIO="([^"]+)"/)?.[1];
        const audio = group && audioGroups.get(group);
        const resolution = variant.match(/\bRESOLUTION=(\d+)x(\d+)/);
        if (!variant.includes('AUDIO=')) {
          variants.push({ url: resolve(line), bandwidth });
        } else if (audio && resolution && (xMedia || approve)) {
          variants.push({ url: resolve(line), bandwidth, audio: resolve(audio), width: Number(resolution[1]), height: Number(resolution[2]) });
        }
        variant = '';
      } else {
        if (!pending || segments.length >= MAX_SEGMENTS) throw new Error('点播分片数量或格式不受支持');
        segments.push(resolve(line));
        pending = false;
      }
    }
  }
  if (pending || variant) throw new Error('播放清单不完整');
  if (lines.some(line => line.startsWith('#EXT-X-STREAM-INF:'))) {
    if (!variants.length || segments.length) throw new Error('暂不支持音视频分离的点播清单');
    return { variant: variants.sort((left, right) => right.bandwidth - left.bandwidth)[0], segments, init, seconds };
  }
  if (!segments.length || !lines.includes('#EXT-X-ENDLIST')) throw new RestrictedPlayback('仅支持已结束的点播视频，无法采集直播');
  return { variant: undefined, segments, init, seconds };
}

export async function saveHlsPlayback(
  response: Response, url: string, hosts: string[], target: string, fetchMedia: MediaFetch, signal: AbortSignal,
  remux: RemuxPlayback, progress?: (completed: number, total: number) => void, approve?: ApproveMedia,
  captured?: CapturedPlayback
): Promise<void> {
  const master = await readPlaylist(response, url, hosts, approve);
  const track = async (source: string) => {
    const list = await readPlaylist(await fetchPlayback(fetchMedia, source, signal, approve), source, hosts, approve);
    if (list.variant) throw new Error('播放清单嵌套层数过多');
    return list;
  };
  const variant = master.variant;
  const video = variant ? await track(variant.url) : master;
  const audio = variant?.audio ? await track(variant.audio) : undefined;
  if (captured) {
    if (Math.abs(video.seconds - captured.seconds) > 0.5) throw new Error('捕获的播放清单与所选视频时长不一致');
    // 加载过多个清单时，子清单可能只有画面，不能单独当成片。
    if (!variant && !captured.single) throw new Error('捕获的播放清单可能缺少声音，请打开原作核对');
  }
  if (audio && (!video.init || !audio.init || !variant?.width || !variant.height ||
      !(video.seconds > 0 && audio.seconds > 0 && Math.abs(video.seconds - audio.seconds) <= 1))) {
    throw new Error('未能确认点播音视频轨道的格式或时长');
  }
  const input = `${target}.stream`;
  const second = `${target}.audio`;
  let size = 0;
  let completed = 0;
  const total = video.segments.length + (audio?.segments.length ?? 0);
  progress?.(0, total);
  const stream = async function* ({ init, segments }: typeof master) {
    for (const part of init ? [init, ...segments] : segments) {
      const result = await fetchPlayback(fetchMedia, part, signal, approve);
      if (/text\/|json|mpegurl|xml/i.test(result.headers.get('content-type') || '')) {
        await result.body?.cancel();
        throw new Error('分片返回的内容不是视频');
      }
      for await (const chunk of mediaChunks(result, MAX_VIDEO_BYTES - size, '视频超过 512 MB')) {
        size += chunk.length;
        yield chunk;
      }
      if (part !== init) progress?.(++completed, total);
    }
  };
  try {
    await fs.promises.writeFile(input, stream(video), { signal });
    if (audio && variant?.width && variant.height) {
      await fs.promises.writeFile(second, stream(audio), { signal });
      await remux(input, 'mov', target, { second, width: variant.width, height: variant.height, seconds: video.seconds });
    } else await remux(input, video.init ? 'mov' : 'mpegts', target);
  } finally {
    await fs.promises.rm(input, { force: true });
    if (audio) await fs.promises.rm(second, { force: true });
  }
}
