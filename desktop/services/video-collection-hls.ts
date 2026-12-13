import fs from 'node:fs';
import { Readable } from 'node:stream';
import { isPlatformUrl } from './video-work-url.ts';
import type { PlayerMedia } from './video-collection-dom.ts';

export type MediaFetch = (url: string, options: RequestInit) => Promise<Response>;
export type PlayerFiles = Omit<PlayerMedia, 'urls'> & { second?: string };
export type RemuxPlayback = (source: string, format: 'mov' | 'mpegts', target: string, player?: PlayerFiles) => Promise<void>;
export const MAX_VIDEO_BYTES = 512 * 1024 * 1024;
const MAX_PLAYLIST_BYTES = 1024 * 1024;
const MAX_SEGMENTS = 2048;

export class RestrictedPlayback extends Error {}
export class UnreadableBlob extends Error {}

export function isPlaybackUrl(hosts: string[], value: string): boolean {
  if (value.length > 8192 || !isPlatformUrl({ hosts }, value)) return false;
  const url = new URL(value);
  return !/\/(?:download|download_video|video_download)(?:[/.]|$)|\.mpd$/i.test(url.pathname) &&
    !url.searchParams.has('download');
}

export async function fetchPlayback(fetchMedia: MediaFetch, url: string, signal: AbortSignal): Promise<Response> {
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

async function readPlaylist(response: Response, base: string, hosts: string[]) {
  const parts: Buffer[] = [];
  for await (const chunk of mediaChunks(response, MAX_PLAYLIST_BYTES, '播放清单过大')) parts.push(chunk);
  const lines = Buffer.concat(parts).toString('utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines[0] !== '#EXTM3U') throw new Error('未识别到有效的点播清单');
  const resolve = (value: string) => {
    const url = new URL(value, base).href;
    if (!isPlaybackUrl(hosts, url)) throw new Error('播放清单含未允许的媒体地址');
    return url;
  };
  const variants: { url: string; bandwidth: number }[] = [];
  const segments: string[] = [];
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
      pending = true;
    } else if (!line.startsWith('#')) {
      if (variant) {
        if (!/\bAUDIO=/.test(variant)) {
          variants.push({ url: resolve(line), bandwidth: Number(variant.match(/\bBANDWIDTH=(\d+)/)?.[1] || 0) });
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
    return { variant: variants.sort((left, right) => right.bandwidth - left.bandwidth)[0].url, segments, init };
  }
  if (!segments.length || !lines.includes('#EXT-X-ENDLIST')) throw new RestrictedPlayback('仅支持已结束的点播视频，无法采集直播');
  return { variant: '', segments, init };
}

export async function saveHlsPlayback(
  response: Response, url: string, hosts: string[], target: string, fetchMedia: MediaFetch, signal: AbortSignal,
  remux: RemuxPlayback, progress?: (completed: number, total: number) => void
): Promise<void> {
  let playlist = await readPlaylist(response, url, hosts);
  if (playlist.variant) {
    const variant = playlist.variant;
    playlist = await readPlaylist(await fetchPlayback(fetchMedia, variant, signal), variant, hosts);
    if (playlist.variant) throw new Error('播放清单嵌套层数过多');
  }
  const { init, segments } = playlist;
  const input = `${target}.stream`;
  const stream = async function* () {
    let size = 0;
    let completed = 0;
    progress?.(completed, segments.length);
    for (const part of init ? [init, ...segments] : segments) {
      const result = await fetchPlayback(fetchMedia, part, signal);
      if (/text\/|json|mpegurl|xml/i.test(result.headers.get('content-type') || '')) {
        await result.body?.cancel();
        throw new Error('分片返回的内容不是视频');
      }
      for await (const chunk of mediaChunks(result, MAX_VIDEO_BYTES - size, '视频超过 512 MB')) {
        size += chunk.length;
        yield chunk;
      }
      if (part !== init) progress?.(++completed, segments.length);
    }
  };
  try {
    await fs.promises.writeFile(input, stream(), { signal });
    await remux(input, init ? 'mov' : 'mpegts', target);
  } finally {
    await fs.promises.rm(input, { force: true });
  }
}
