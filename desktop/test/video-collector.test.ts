import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { VideoPlatformRegistry, isPlatformUrl, platformSearchUrl } from '../services/video-platforms.ts';
import { VideoCollector, saveCollectionVideo } from '../services/video-collector.ts';
import { VIDEO_ANCHOR_SCRIPT, VIDEO_DETAIL_READY, VIDEO_DETAIL_SCRIPT, matchesSelectedWork, videoAnchors, type CollectionPage } from '../services/video-collection-dom.ts';

function environment(context: TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sydney-collection-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const registry = new VideoPlatformRegistry(directory);
  return { directory, registry };
}

const input = {
  label: '示例平台', home: 'https://www.example.com', creator: 'https://creator.example.com/',
  upload: 'https://upload.example.com/add', searchUrlTemplate: 'https://search.example.com/?keyword={query}',
  hosts: ['media.example.com']
};

test('自定义平台保存后重启仍有独立分区，模板自动识别搜索域名，编辑不创建副本', context => {
  const { directory, registry } = environment(context);
  const saved = registry.save(input);
  const second = registry.save({ label: '第二站', home: input.home });
  assert.notEqual(saved.id, second.id);
  assert.equal(registry.views().length, 6);
  assert.equal('partition' in saved, false);
  const reopened = new VideoPlatformRegistry(directory);
  const config = reopened.get(saved.id);
  assert.equal(config.partition, `persist:sydney-video-publish-${saved.id}`);
  assert.equal(config.builtin, false);
  assert.ok(isPlatformUrl(config, 'https://media.example.com/clip.mp4'));
  assert.equal(platformSearchUrl(config, '  好 & ?  '), 'https://search.example.com/?keyword=%E5%A5%BD%20%26%20%3F');
  assert.throws(() => platformSearchUrl(reopened.get(second.id), '内容'), /未设置搜索地址/);
  reopened.save({ ...saved, label: '新平台名' });
  assert.equal(reopened.get(saved.id).label, '新平台名');
  assert.equal(reopened.list().length, 6);
  reopened.remove(saved.id);
  assert.throws(() => new VideoPlatformRegistry(directory).get(saved.id), /未知/);
});

test('内置平台不可修改，拒绝错误的平台地址、域名、ID 和搜索模板', context => {
  const { registry } = environment(context);
  assert.throws(() => registry.remove('bilibili'), /内置/);
  assert.throws(() => registry.save({ ...input, id: 'douyin' }), /内置/);
  for (const patch of [
    { id: '../bad' }, { id: '' }, { home: 'javascript:alert(1)' }, { home: 'https://user:pwd@example.com' },
    { hosts: ['com'] }, { hosts: ['https://example.com'] }, { searchUrlTemplate: 'https://example.com/?q=plain' },
    { searchUrlTemplate: 'https://{query}.example.com/' }, { searchUrlTemplate: 'https://example.com/{query}?q={query}' }
  ]) assert.throws(() => registry.save({ ...input, ...patch }));
  assert.equal(registry.views().length, 4);
});

test('候选结果只读已渲染 DOM，登录及验证页停止，去重后只保留所属平台链接', context => {
  const { registry } = environment(context);
  const config = registry.get('douyin');
  const url = 'https://www.douyin.com/video/1';
  const cards = [
    { title: '  作品  ', url }, { title: '重复', url: `${url}?utm_source=other` },
    { title: '无效', url: 'https://evil-douyin.com/video/1' }, { title: '无效', url: 'file:///test' }
  ];
  const anchors = videoAnchors(config, { cards });
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].title, '作品');
  assert.throws(() => videoAnchors(config, { cards, barrier: '需要登录' }), /需要登录/);
  for (const script of [VIDEO_ANCHOR_SCRIPT, VIDEO_DETAIL_READY, VIDEO_DETAIL_SCRIPT]) {
    const page = { location: { pathname: '/search' }, document: {
      body: { innerText: '请完成安全验证' }, querySelector: () => null, querySelectorAll: () => []
    } };
    const result = vm.runInNewContext(script, page);
    if (typeof result === 'boolean') assert.equal(result, true);
    else assert.match(result.barrier, /验证/);
    assert.doesNotMatch(script, /fetch\(|scrollTo\(|scrollBy\(|\.click\(/);
  }
});

test('作品详情只接受同一作品，拒绝重定向的推荐视频和不同分集', context => {
  const { registry } = environment(context);
  const original = 'https://www.douyin.com/video/123';
  const matches = (url: string) => matchesSelectedWork(registry.get('douyin'), original, url);
  assert.ok(matches('https://www.douyin.com/search/abc?modal_id=123'));
  assert.ok(!matches('https://www.douyin.com/video/124'));
  assert.ok(!matches('https://www.douyin.com/'));
  assert.ok(!matches('https://outside.example.com/video/123'));
  assert.ok(matchesSelectedWork(registry.get('xiaohongshu'), 'https://www.xiaohongshu.com/search_result/abcd',
    'https://www.xiaohongshu.com/explore/abcd'));
  const part = 'https://www.bilibili.com/video/BV001?p=1';
  assert.ok(!matchesSelectedWork(registry.get('bilibili'), part, part.replace('p=1', 'p=2')));
  const custom = registry.save(input);
  assert.ok(!matchesSelectedWork(custom, 'https://www.example.com/watch?v=1', 'https://www.example.com/watch?v=2'));
});

function fixture(context: TestContext) {
  const { directory, registry } = environment(context);
  const inspected: string[] = [];
  const media: string[] = [];
  const searches: string[] = [];
  const details = new Map<string, CollectionPage>();
  const collector = new VideoCollector(directory, registry, {
    search(platform, query) { searches.push(platformSearchUrl(registry.get(platform), query)); },
    async readPage<Result>(platform: string) {
      const url = registry.get(platform).home;
      const cards = [1, 2].map(index => ({ title: `作品 ${index}`, url: `${url}video/${index}` }));
      return { url, data: { cards } as Result };
    },
    async inspectCreatorDom<Result>(_platform: string, url: string) {
      inspected.push(url);
      return { finalUrl: url, data: (details.get(url) ?? {}) as Result };
    }
  }, async (url, options) => {
    assert.equal(options.credentials, 'include');
    assert.equal(options.redirect, 'error');
    media.push(url);
    return new Response('0000ftypisom0000', { headers: { 'content-type': 'video/mp4' } });
  });
  return { collector, details, media, inspected, searches, directory };
}

test('跨平台搜索和锚定不打开详情，确认后仅处理所选作品并复用已保存文件', async context => {
  const { collector, details, media, inspected, searches } = fixture(context);
  const platforms = ['douyin', 'bilibili'];
  collector.search(platforms, '夏天');
  assert.equal(searches.length, 2);
  const { anchors } = await collector.anchor(platforms);
  assert.equal(anchors.length, 4);
  assert.deepEqual(inspected, []);
  assert.deepEqual(collector.list(), []);
  await assert.rejects(collector.collect([], () => {}), /勾选/);
  await assert.rejects(collector.collect([anchors[0].id, 'forged'], () => {}), /失效/);
  assert.deepEqual(inspected, []);
  const selected = anchors[2];
  details.set(selected.url, { title: '详细标题', copyText: '一段文案', media: ['https://cdn.bilivideo.com/video.mp4'] });
  const result = await collector.collect([selected.id, selected.id], progress => assert.equal(progress.total, 1));
  assert.deepEqual(inspected, [selected.url]);
  assert.equal(result[0].status, 'collected');
  assert.equal(result[0].copyText, '一段文案');
  assert.ok(fs.existsSync(collector.videoPath(selected.id)));
  await collector.collect([selected.id], () => {});
  assert.equal(collector.list().length, 1);
  assert.equal(media.length, 1);
  collector.search(platforms, '冬天');
  await assert.rejects(collector.collect([selected.id], () => {}), /失效/);
});

test('遇到登录墙停止该平台，其他平台无直链时保留来源与文案，不下载站外内容', async context => {
  const { collector, details, media, inspected } = fixture(context);
  const { anchors } = await collector.anchor(['douyin', 'bilibili']);
  details.set(anchors[0].url, { barrier: '请登录' });
  details.set(anchors[2].url, { copyText: '可读文案', media: ['blob:video', 'https://outside.example.com/file.mp4'] });
  const items = await collector.collect(anchors.map(item => item.id), () => {});
  assert.equal(inspected.length, 3);
  assert.equal(inspected.includes(anchors[1].url), false);
  assert.deepEqual(items.map(item => item.status), ['failed', 'failed', 'video-unavailable', 'video-unavailable']);
  assert.equal(items[2].copyText, '可读文案');
  assert.equal(items[2].url, anchors[2].url);
  assert.deepEqual(media, []);
});

test('拒绝 HTML、残缺和超限的下载，临时文件不会被当作成片', async context => {
  const { directory } = environment(context);
  for (const response of [
    new Response('<html></html>', { headers: { 'content-type': 'video/mp4' } }),
    new Response('bad', { headers: { 'content-type': 'text/html' } }),
    new Response('0000ftypisom', { headers: { 'content-type': 'video/mp4', 'content-length': '200' } }),
    new Response('0000ftypisom', { headers: { 'content-length': '600000000' } })
  ]) {
    await assert.rejects(saveCollectionVideo('https://example.com/test', path.join(directory, 'clip'), async () => response));
    assert.deepEqual(fs.readdirSync(directory), []);
  }
});
