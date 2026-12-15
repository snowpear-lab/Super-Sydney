import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { videoDetailScripts } from '../services/video-collection-dom.ts';
import { VideoCollector } from '../services/video-collector.ts';
import { VideoPlatformRegistry } from '../services/video-platforms.ts';
import { hasXhsWatermark } from '../services/xhs-video-watermark.ts';

const note = 'https://www.xiaohongshu.com/explore/abcd';
const blob = 'blob:https://www.xiaohongshu.com/player';
const primary = 'https://sns-video-qc.xhscdn.com/player.mp4';
const alternate = 'https://sns-video-qc.xhscdn.com/alternative.mp4';

test('小红书分享地址不遮蔽动态播放器，也不收录其他笔记的视频', () => {
  const location = new URL(note);
  const player = {
    currentSrc: blob, readyState: 4, duration: 12, videoWidth: 720, videoHeight: 1280,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 360, bottom: 640, width: 360, height: 640 }),
    closest: () => null, getAttribute: () => null, matches: () => false, querySelectorAll: () => []
  };
  const schema = { closest: () => null, textContent: JSON.stringify([
    { '@type': 'VideoObject', url: '/explore/other', contentUrl: 'https://sns-video-qc.xhscdn.com/other.mp4' },
    { '@type': 'VideoObject', url: note, contentUrl: alternate }
  ]) };
  const page = {
    URL, location, innerHeight: 720, innerWidth: 1280, getComputedStyle: () => ({}),
    performance: { now: () => 5000, getEntriesByType: () => [
      { name: primary, initiatorType: 'video', responseStatus: 206, contentType: 'video/mp4' }
    ] },
    document: {
      baseURI: note, body: { innerText: '' },
      head: { querySelector: (selector: string) => selector.includes('og:video:url') ? { content: alternate } : null },
      querySelectorAll: (selector: string) => selector === 'video' ? [player] : selector.startsWith('script[') ? [schema] : []
    }
  };
  const { script } = videoDetailScripts('xiaohongshu');
  const detail = vm.runInNewContext(script, page);
  assert.deepEqual([...detail.media], [blob, alternate]);
  assert.deepEqual([...detail.playerMedia.urls], [primary]);
  player.matches = () => true;
  assert.deepEqual([...vm.runInNewContext(script, page).media], []);
});

test('小红书逐个抽检来源，保留原始字节、文案和已有文件，受限时停止', async context => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sydney-xhs-media-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const makeClip = (name: string, badge: boolean) => {
    const file = path.join(directory, `${name}.mp4`);
    const frame = Buffer.alloc(360 * 640, 40);
    if (badge) {
      for (let row = 0; row < 21; row++) for (let column = 0; column < 42; column++) {
        const radius = Math.max(0, 10 - column, column - 31);
        if (radius ** 2 + (row - 10) ** 2 > 100) continue;
        const ink = row >= 5 && row <= 15 && column >= 6 && column <= 35 && column % 5 < 3;
        frame[(607 + row) * 360 + 308 + column] = ink ? 40 : 255;
      }
    }
    const process = spawnSync('ffmpeg', ['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', '360x640',
      '-i', 'pipe:0', '-frames:v', '1', '-c:v', 'mpeg4', '-q:v', '2', file], { input: frame, windowsHide: true });
    assert.equal(process.status, 0, process.error?.message || process.stderr.toString());
    return file;
  };
  const marked = makeClip('marked', true);
  const clean = makeClip('clean', false);
  assert.equal(await hasXhsWatermark(marked), true);
  assert.equal(await hasXhsWatermark(clean), false);
  const requests: string[] = [];
  const media = [blob, alternate];
  const collector = new VideoCollector(directory, new VideoPlatformRegistry(directory), {
    async search() { return []; },
    async inspectCollection(_platform, url, _ready, _script, _timeout, consume) {
      await consume(url, { copyText: '原作正文', media }, async source => {
        requests.push(source);
        if (source === primary) return new Response(null, { status: 403 });
        return new Response(fs.readFileSync(source === alternate ? clean : marked));
      });
    }
  });
  collector.setPicker(true);
  collector.toggle('xiaohongshu', { title: '视频笔记', url: note });
  const [{ id }] = collector.selection();
  const [saved] = await collector.collect([id], () => {});
  assert.equal(saved.status, 'collected', saved.error);
  assert.deepEqual(requests, [blob, alternate]);
  assert.deepEqual(fs.readFileSync(saved.videoPath), fs.readFileSync(clean));
  const retry = async () => (await collector.retry(id, () => {}))[0];
  requests.length = 0;
  assert.equal((await retry()).videoPath, saved.videoPath);
  assert.deepEqual(requests, []);
  fs.copyFileSync(marked, saved.videoPath);
  media.pop();
  const failed = await retry();
  assert.match(failed.error, /水印.*原文件已保留/);
  assert.equal(collector.videoPath(id), saved.videoPath);
  assert.equal(fs.readFileSync(collector.copyPath(id), 'utf8'), '原作正文\n');
  media.push(alternate);
  const replaced = await retry();
  assert.equal(replaced.status, 'collected', replaced.error);
  assert.notEqual(replaced.videoPath, saved.videoPath);
  assert.deepEqual(fs.readFileSync(replaced.videoPath), fs.readFileSync(clean));
  assert.deepEqual(fs.readFileSync(saved.videoPath), fs.readFileSync(marked));
  assert.equal(replaced.copyPath, replaced.videoPath.replace(/\.mp4$/, '.txt'));
  collector.toggle('xiaohongshu', { title: '另一条笔记', url: `${note}2` });
  const second = collector.selection()[1].id;
  media.pop();
  const [onlyMarked] = await collector.collect([second], () => {});
  assert.equal(onlyMarked.status, 'video-unavailable');
  assert.match(onlyMarked.error, /水印/);
  assert.equal(onlyMarked.videoPath, '');
  assert.equal(fs.readFileSync(collector.copyPath(second), 'utf8'), '原作正文\n');
  assert.ok(!fs.readdirSync(path.dirname(saved.videoPath)).some(name => name.endsWith('.part')));
  requests.length = 0;
  media.splice(0, 1, primary, alternate);
  const [restricted] = await collector.retry(second, () => {});
  assert.match(restricted.error, /HTTP 403/);
  assert.deepEqual(requests, [primary]);
});
