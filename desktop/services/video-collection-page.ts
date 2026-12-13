import type { WebContents } from 'electron';
import { RestrictedPlayback, UnreadableBlob, type MediaFetch } from './video-collection-hls.ts';

export function pageMediaFetch(contents: Pick<WebContents, 'isDestroyed' | 'getURL' | 'executeJavaScriptInIsolatedWorld'>,
  page: string): MediaFetch {
  const run = async (code: string) => {
    if (contents.isDestroyed() || contents.getURL() !== page) throw new RestrictedPlayback('视频页面已切换，请重试');
    return contents.executeJavaScriptInIsolatedWorld(1025, [{ code }]);
  };
  return async (media, options) => {
    const blob = media.startsWith(`blob:${new URL(page).origin}/`);
    if (!blob && !media.startsWith('https:')) throw new RestrictedPlayback('视频来源与当前页面不一致');
    options.signal?.throwIfAborted();
    const info = await run(`(async () => {
      if (location.href !== ${JSON.stringify(page)}) return null;
      const response = await fetch(${JSON.stringify(media)}, {
        credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(120000)
      }).catch(() => null);
      if (!response) return null;
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return { status: response.status };
      }
      globalThis.videoReader = response.body.getReader();
      return {
        status: response.status, type: response.headers.get('content-type'),
        size: response.headers.get('content-length'), range: response.headers.get('content-range'), readable: true
      };
    })()`);
    if (!info) {
      if (blob) throw new UnreadableBlob('播放器未提供可读取的完整音画，请打开原作确认播放后重试');
      throw new RestrictedPlayback('作品页无法读取视频，请打开原作确认可播放后重试');
    }
    if (!info.readable) return new Response(null, { status: info.status });
    const headers = new Headers();
    if (info.type) headers.set('content-type', info.type);
    if (info.size) headers.set('content-length', info.size);
    if (info.range) headers.set('content-range', info.range);
    const cancel = async () => {
      await run(`(() => {
        const reader = globalThis.videoReader;
        delete globalThis.videoReader;
        return reader?.cancel();
      })()`).catch(() => undefined);
    };
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          options.signal?.throwIfAborted();
          const chunk = await run('globalThis.videoReader.read()');
          if (chunk.done) {
            await run('delete globalThis.videoReader');
            controller.close();
          }
          else controller.enqueue(new Uint8Array(chunk.value));
        } catch (error) {
          await cancel();
          throw error;
        }
      },
      cancel
    });
    return new Response(stream, { status: info.status, headers });
  };
}
