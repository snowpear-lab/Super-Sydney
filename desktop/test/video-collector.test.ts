import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { VideoPlatformRegistry, isPlatformUrl } from '../services/video-platforms.ts';
import { VideoCollector, saveCollectionVideo } from '../services/video-collector.ts';
import { videoDetailScripts, matchesSelectedWork, videoAnchor, type CollectionPage } from '../services/video-collection-dom.ts';
import { pageMediaFetch } from '../services/video-collection-page.ts';
import { captureMedia, capturedManifests, withNetworkMedia } from '../services/video-network.ts';
import { RestrictedPlayback, UnreadableBlob } from '../services/video-collection-hls.ts';
import { isVideoSearchPage, videoSearchScript } from '../services/video-search.ts';
import { filterVideoResults } from '../services/video-search-stats.ts';
import type { VideoSearchPage } from '../services/video-picker-dom.ts';

function environment(context: TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sydney-collection-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const registry = new VideoPlatformRegistry(directory);
  return { directory, registry };
}

const input = {
  label: '示例平台', home: 'https://www.example.com', creator: 'https://creator.example.com/',
  upload: 'https://upload.example.com/add',
  hosts: ['media.example.com']
};

function mediaFile(handler = 'vide') {
  const box = (kind: string, content: Buffer) => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(content.length + 8);
    header.write(kind, 4);
    return Buffer.concat([header, content]);
  };
  const track = box('hdlr', Buffer.concat([Buffer.alloc(8), Buffer.from(handler)]));
  return Buffer.concat([
    box('ftyp', Buffer.from('isom')), box('mdat', Buffer.from('payload')),
    box('moov', box('trak', box('mdia', track)))
  ]);
}

test('自定义平台不需要搜索模板，重启仍有独立分区，编辑不创建副本', context => {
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
  assert.equal('searchUrlTemplate' in config, false);
  reopened.save({ ...saved, label: '新平台名' });
  assert.equal(reopened.get(saved.id).label, '新平台名');
  assert.equal(reopened.list().length, 6);
  reopened.remove(saved.id);
  assert.throws(() => new VideoPlatformRegistry(directory).get(saved.id), /未知/);
});

test('旧版平台保留原有域名，忽略搜索网址模板', context => {
  const { directory, registry } = environment(context);
  fs.writeFileSync(path.join(directory, 'video-platforms.json'), JSON.stringify([{
    ...input, id: 'custom-old', searchUrlTemplate: 'https://search.example.com/?q={query}', hosts: ['search.example.com']
  }]));
  const saved = registry.get('custom-old');
  assert.ok(saved.hosts.includes('search.example.com'));
  assert.equal('searchUrlTemplate' in saved, false);
});

test('下载授权按平台和完整媒体域名记住，不授予网页导航权限，换站或撤销时清除', context => {
  const { directory, registry } = environment(context);
  const first = registry.save({ ...input, mediaHosts: ['injected.org'] });
  const second = registry.save(input);
  const host = 'cdn.media.example.org';
  assert.deepEqual(first.mediaHosts, []);
  registry.rememberMediaHost(first.id, host);
  const reopened = new VideoPlatformRegistry(directory);
  const saved = reopened.get(first.id);
  assert.deepEqual(saved.mediaHosts, [host]);
  assert.ok(!isPlatformUrl(saved, `https://${host}/`));
  assert.deepEqual(reopened.get(second.id).mediaHosts, []);
  assert.deepEqual(reopened.save({ ...saved, mediaHosts: [] }).mediaHosts, []);
  reopened.rememberMediaHost(first.id, host);
  assert.deepEqual(reopened.save({ ...saved, home: 'https://new.example.org/' }).mediaHosts, []);
  assert.throws(() => reopened.rememberMediaHost('douyin', host), /授权/);
});

test('自定义平台的第二个播放器在首屏之外时仍要求手动选片', () => {
  const player = (top: number) => ({
    getBoundingClientRect: () => ({ top, left: 0, right: 400, bottom: top + 200, width: 400, height: 200 }),
    closest: () => null
  });
  const result = vm.runInNewContext(videoDetailScripts('custom-test', false, true).script, {
    location: new URL('https://www.example.org/episode/5'), getComputedStyle: () => ({}), innerHeight: 600, innerWidth: 900,
    document: { body: {}, querySelectorAll: (selector: string) => selector === 'video' ? [player(10), player(1200)] : [] }
  });
  assert.match(result.mediaError, /手动选片/);
  assert.equal(result.media, undefined);
});

test('内置平台不可修改，拒绝错误的平台地址、域名和 ID', context => {
  const { registry } = environment(context);
  assert.throws(() => registry.remove('bilibili'), /内置/);
  assert.throws(() => registry.save({ ...input, id: 'douyin' }), /内置/);
  for (const patch of [
    { id: '../bad' }, { id: '' }, { home: 'javascript:alert(1)' }, { home: 'https://user:pwd@example.com' },
    { hosts: ['com'] }, { hosts: ['https://example.com'] }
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
  const anchors = cards.map(card => videoAnchor(config, card));
  assert.equal(anchors[0]?.id, anchors[1]?.id);
  assert.equal(anchors[0]?.title, '作品');
  assert.deepEqual(anchors.slice(2), [null, null]);
  for (const script of Object.values(videoDetailScripts('douyin'))) {
    const page = { location: { pathname: '/search' }, document: {
      body: { innerText: '请完成安全验证' }, querySelector: () => null, querySelectorAll: () => []
    } };
    const result = vm.runInNewContext(script, page);
    if (typeof result === 'boolean') assert.equal(result, true);
    else assert.match(result.barrier, /验证/);
    assert.doesNotMatch(script, /fetch\(|scrollTo\(|scrollBy\(|\.click\(/);
  }
});

test('从主播放器、延迟加载源和同一作品的公开元数据抓取，忽略下载按钮及推荐作品', () => {
  const location = new URL('https://www.douyin.com/video/42');
  const fields = new Map([['src', '/play/42.mp4'], ['data-hls-src', '/media/42.m3u8']]);
  const player = {
    currentSrc: 'https://www.douyin.com/play/42.mp4',
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 600, height: 400, right: 610, bottom: 410 }),
    matches: () => false,
    closest: () => null,
    getAttribute: (key: string) => fields.get(key),
    querySelectorAll: () => [{ getAttribute: (key: string) => key === 'src' ? '/alt/42.webm' : null }]
  };
  const entry = (id: number) => ({
    url: `/video/${id}`, '@type': 'VideoObject', contentUrl: `/clip/${id}.mp4`, description: `作品 ${id}`
  });
  const schema = { closest: () => null, textContent: JSON.stringify({ '@graph': [entry(1), entry(42)] }) };
  const page = {
    URL, location, performance: { now: () => 100 }, innerHeight: 800, innerWidth: 1200, getComputedStyle: () => ({}),
    document: {
      baseURI: location.href,
      head: { querySelector: (selector: string) => selector.includes('og:video:url') ? { content: '/og/42.mp4' } : null },
      body: { innerText: '' },
      querySelectorAll: (selector: string) => {
        assert.doesNotMatch(selector, /\bdownload\b|a\[href/);
        if (selector === 'video') return [player];
        if (selector.startsWith('script[')) return [schema];
        return [];
      }
    }
  };
  const { script, ready } = videoDetailScripts('douyin');
  assert.equal(vm.runInNewContext(ready, page), true);
  const result = vm.runInNewContext(script, page);
  assert.deepEqual(Array.from(result.media), [
    '/play/42.mp4', '/media/42.m3u8', '/alt/42.webm', '/clip/42.mp4', '/og/42.mp4'
  ].map(part => new URL(part, location).href));
  assert.equal(result.copyText, '作品 42');
  player.matches = () => true;
  const restricted = vm.runInNewContext(script, page);
  assert.equal(restricted.media.length, 0);
  assert.match(restricted.mediaError, /限制/);
  assert.equal(restricted.copyText, '作品 42');
});

test('抖音等待主播放器，排除页头小视频、扫码提示和其他作品的播放器', () => {
  const location = new URL('https://www.douyin.com/video/43');
  const container = { className: 'player video_43', getAttribute: () => null };
  const video = {
    currentSrc: 'https://media.douyinvod.com/main.mp4', readyState: 0,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 }),
    closest: (selector: string) => selector.includes('player-container') ? container : null,
    getAttribute: () => null, matches: () => false, querySelectorAll: () => []
  };
  const small = {
    ...video, readyState: 4, currentSrc: 'https://media.douyinvod.com/small.mp4',
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 })
  };
  const players = [small];
  const page = {
    URL, location, performance: { now: () => 5000 }, innerHeight: 800, innerWidth: 1200, getComputedStyle: () => ({}),
    document: {
      baseURI: location.href, head: { querySelector: () => null }, body: { innerText: '' },
      querySelectorAll: (selector: string) => selector === 'video' ? players :
        selector.includes('article p') ? [{ ...small, innerText: '打开「抖音APP」扫一扫' }] : []
    }
  };
  const { script, ready } = videoDetailScripts('douyin');
  assert.equal(vm.runInNewContext(script, page).media.length, 0);
  assert.equal(vm.runInNewContext(ready, page), false);
  players.push(video);
  assert.equal(vm.runInNewContext(ready, page), false);
  video.readyState = 4;
  assert.equal(vm.runInNewContext(ready, page), true);
  const detail = vm.runInNewContext(script, page);
  assert.deepEqual([...detail.media], [video.currentSrc]);
  assert.equal(detail.copyText, '');
  container.className = 'player video_44';
  assert.match(vm.runInNewContext(script, page).mediaError, /不一致/);
});

test('仅在确认作品的独立动态播放器中匹配 MP4，去重范围请求并排除混杂或受限来源', () => {
  const location = new URL('https://www.douyin.com/video/43');
  const container = { className: 'video_43', getAttribute: () => null };
  const player = {
    currentSrc: 'blob:https://www.douyin.com/test', readyState: 4, duration: 112.4, videoWidth: 768, videoHeight: 576,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 }),
    closest: (selector: string) => selector.includes('player-container') ? container : null,
    getAttribute: () => null, matches: () => false, querySelectorAll: () => []
  };
  const picture = 'https://media.douyinvod.com/picture';
  const sound = 'https://media.douyinvod.com/sound';
  const entry = { name: picture, initiatorType: 'fetch', responseStatus: 206, contentType: 'video/mp4' };
  const entries = [{ ...entry, name: 'https://unrelated.invalid/video' },
    { ...entry, name: `${picture}/error`, responseStatus: 403 }, { ...entry, name: `${picture}/text`, contentType: 'text/html' }];
  const page = {
    URL, location, performance: { now: () => 5000, getEntriesByType: () => entries },
    innerHeight: 800, innerWidth: 1200, getComputedStyle: () => ({}),
    document: {
      baseURI: location.href, head: { querySelector: () => null }, body: { innerText: '' },
      querySelectorAll: (selector: string) => selector === 'video' ? [player] : []
    }
  };
  const { script, ready } = videoDetailScripts('douyin');
  assert.equal(vm.runInNewContext(ready, page), false);
  entries.push(entry, entry);
  assert.equal(vm.runInNewContext(ready, page), false);
  entries.push({ ...entry, name: sound });
  assert.equal(vm.runInNewContext(ready, page), true);
  const data = vm.runInNewContext(script, page);
  assert.deepEqual([...data.playerMedia.urls], [picture, sound]);
  assert.deepEqual([...data.media], [player.currentSrc]);
  assert.equal(data.playerMedia.seconds, player.duration);
  const signed = (key: string, file: string) => `https://v5-dy.zjcdn.com/${key.repeat(32)}/6b2b809e/video/tos/cn/${file}/?a=6383`;
  const previous = entries.splice(0);
  // 页面记录已满或尚未写入时，用网络层捕获的来源。
  const captured = [{ ...entry }, { ...entry, name: sound }];
  assert.deepEqual([...vm.runInNewContext(script, { ...page, networkMedia: captured }).playerMedia.urls], [picture, sound]);
  for (const [key, file] of [['a', 'picture'], ['b', 'sound'], ['c', 'picture']]) {
    entries.push({ name: signed(key, file), initiatorType: 'fetch', responseStatus: 0, contentType: '' });
  }
  assert.deepEqual([...vm.runInNewContext(script, page).playerMedia.urls], [signed('a', 'picture'), signed('b', 'sound')]);
  entries.splice(0, entries.length, ...previous);
  entries.push({ ...entry, name: `${picture}/other` });
  assert.equal(vm.runInNewContext(script, page).playerMedia, undefined);
  entries.pop();
  container.className = 'video_44';
  assert.match(vm.runInNewContext(script, page).mediaError, /不一致/);
  container.className = '';
  assert.equal(vm.runInNewContext(script, page).playerMedia, undefined);
  container.className = 'video_43';
  player.matches = () => true;
  assert.equal(vm.runInNewContext(script, page).playerMedia, undefined);
  assert.match(vm.runInNewContext(script, page).mediaError, /限制/);
});

test('B 站等待所选分集的两条动态轨道，排除嵌入页、重复范围请求和混杂来源', () => {
  const location = new URL('https://www.bilibili.com/video/BV123/?p=2');
  const player = {
    currentSrc: `blob:${location.origin}/player`, readyState: 4, duration: 35, videoWidth: 960, videoHeight: 540,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 640, bottom: 360, width: 640, height: 360 }),
    closest: () => null, matches: () => false, getAttribute: () => null, querySelectorAll: () => []
  };
  const picture = 'https://video.bilivideo.com/123-1-30032.m4s?part=2';
  const sound = 'https://audio.bilivideo.cn/123-1-30280.m4s';
  const entry = { name: picture, initiatorType: 'xmlhttprequest', responseStatus: 206, contentType: 'video/mp4' };
  const entries = [entry, entry, { ...entry, name: 'https://notbilivideo.com/other.m4s' },
    { ...entry, name: 'https://video.bilivideo.com/preview.mp4' }, { ...entry, name: sound, responseStatus: 403 }];
  const meta = new Map([['og:url', '/video/BV123/'], ['og:video', 'https://player.bilibili.com/player.html']]);
  const page = {
    URL, location, performance: { now: () => 5000, getEntriesByType: () => entries },
    innerHeight: 800, innerWidth: 1200, getComputedStyle: () => ({}),
    document: {
      baseURI: location.href, body: { innerText: '' },
      head: { querySelector: (selector: string) => ({ content: meta.get(selector.split('"')[1]) || '' }) },
      querySelectorAll: (selector: string) => selector === 'video' ? [player] : []
    }
  };
  const { script, ready } = videoDetailScripts('bilibili');
  assert.equal(vm.runInNewContext(ready, page), false);
  entries.push({ name: sound, initiatorType: 'fetch', responseStatus: 0, contentType: '' });
  assert.equal(vm.runInNewContext(ready, page), true);
  const data = vm.runInNewContext(script, page);
  assert.deepEqual([...data.media], [player.currentSrc]);
  assert.deepEqual([...data.playerMedia.urls], [picture, sound]);
  const mirror = 'https://upos-hz-mirrorakam.akamaized.net/123-1-30280.m4s';
  const sharper = 'https://video.bilivideo.com/123-1-30080.m4s';
  entries.push({ ...entry, name: 'https://other.akamaized.net/123-1-30216.m4s' }, { ...entry, name: mirror },
    { ...entry, name: sharper }, { ...entry, name: 'https://video.bilivideo.cn/123-1-30080.m4s', responseStatus: 0 });
  assert.deepEqual([...vm.runInNewContext(script, page).playerMedia.urls], [sharper, mirror]);
  location.pathname = '/zh-Hans/video/BV123/';
  assert.deepEqual([...vm.runInNewContext(script, page).playerMedia.urls], [sharper, mirror]);
  location.pathname = '/video/BV123/';
  entries.push({ ...entry, name: 'https://video.bilivideo.com/456-1-30032.m4s' });
  assert.equal(vm.runInNewContext(script, page).playerMedia, undefined);
  entries.pop();
  for (const url of ['/video/BV123/?p=1', '/video/BV456/']) {
    meta.set('og:url', url);
    assert.equal(vm.runInNewContext(script, page).playerMedia, undefined);
  }
  meta.set('og:url', location.href);
  player.matches = () => true;
  assert.match(vm.runInNewContext(script, page).mediaError, /限制/);
  assert.equal(vm.runInNewContext(script, page).playerMedia, undefined);
});

test('小红书详情页识别同页动态视频 CDN 资源并保留音画下载来源', () => {
  const location = new URL('https://www.xiaohongshu.com/explore/6b197bf00000000009018412');
  const container = {
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 900, bottom: 700, width: 900, height: 700 }),
    closest: () => null,
    contains: (element: unknown) => element === player,
    querySelector: () => player
  };
  const player = {
    currentSrc: 'blob:https://www.xiaohongshu.com/player', readyState: 4, duration: 18.2, videoWidth: 720, videoHeight: 960,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 720, bottom: 960, width: 720, height: 960 }),
    closest: (selector: string) => selector.includes('note-container') ? container : null,
    getAttribute: () => null, matches: () => false, querySelectorAll: () => []
  };
  const source = 'https://sns-video-qc.xhscdn.com/stream/video/clip';
  const page = {
    URL, location, performance: { now: () => 5000, getEntriesByType: () => [{
      name: source, initiatorType: 'video', responseStatus: 0, contentType: ''
    }] },
    innerHeight: 1000, innerWidth: 1200, getComputedStyle: () => ({}),
    document: {
      baseURI: location.href, head: { querySelector: () => null }, body: { innerText: '' },
      querySelectorAll: (selector: string) => {
        if (selector === 'video') return [player];
        if (selector.includes('.note-container')) return [container];
        return [];
      }
    }
  };
  const { script, ready } = videoDetailScripts('xiaohongshu');
  for (const prefix of ['explore', 'search_result', 'search_result_ai', 'user/profile/owner', 'discovery/item']) {
    location.pathname = `/${prefix}/6b197bf00000000009018412`;
    assert.equal(vm.runInNewContext(ready, page), true);
    const data = vm.runInNewContext(script, page);
    assert.deepEqual({ ...data.playerMedia, urls: [...data.playerMedia.urls] }, { urls: [source], seconds: 18.2, width: 720, height: 960 });
    assert.deepEqual([...data.media], [player.currentSrc]);
  }
  location.pathname = '/search_result';
  assert.equal(vm.runInNewContext(ready, page), false);
  location.pathname = '/404';
  assert.match(vm.runInNewContext(script, page).barrier, /无法访问/);
});

test('抖音详情没有独立描述时保留完整标题，保存 TXT 并标注来源', async context => {
  const location = new URL('https://www.douyin.com/video/43');
  const title = '一段没有独立描述节点的抖音作品文案'.repeat(12) + ' #AIGC';
  const page = {
    URL, location, performance: { now: () => 5000 }, innerHeight: 800, innerWidth: 1200,
    getComputedStyle: () => ({}),
    document: {
      baseURI: location.href,
      title: '抖音',
      head: { querySelector: () => null },
      body: { innerText: '' },
      querySelectorAll: (selector: string) => selector === 'video' ? [{
        currentSrc: 'https://v3.douyinvod.com/video-43.mp4',
        getBoundingClientRect: () => ({ left: 10, top: 10, width: 600, height: 400, right: 610, bottom: 410 }),
        matches: () => false,
        closest: () => null,
        getAttribute: () => null,
        querySelectorAll: () => []
      }] : selector.includes('h1') ? [{
        getBoundingClientRect: () => ({ left: 10, top: 440, width: 600, height: 40, right: 610, bottom: 480 }),
        closest: () => null,
        innerText: title
      }] : []
    }
  };
  const result = vm.runInNewContext(videoDetailScripts('douyin').script, page);
  assert.equal(result.title, title);
  const { collector, details, pick } = fixture(context);
  collector.setPicker(true);
  pick('douyin', 43);
  details.set(location.href, result);
  const [row] = await collector.collect([collector.selection()[0].id], () => {});
  assert.equal(row.status, 'collected', row.error);
  assert.equal(row.copySource, 'title');
  assert.equal(row.copyText, title);
  assert.equal(fs.readFileSync(collector.copyPath(row.id), 'utf8'), `${title}\n`);
  details.set(location.href, { copyText: '补充正文' });
  const [updated] = await collector.collect([row.id], () => {});
  assert.equal(updated.copySource, undefined);
  assert.equal(updated.copyText, '补充正文');
});

test('站内搜索只向搜索框输入原文，触发平台控件，不构造网址或提交无关表单', async () => {
  const keyword = `夏天 & 中文 "'); location.href='x'`;
  const events: string[] = [];
  let value = '';
  const box = {
    getBoundingClientRect: () => ({ width: 250, height: 36 }),
    matches: (selector: string) => selector.includes('[type="search"]'),
    closest: (selector: string) => selector.startsWith('form,') ? { querySelectorAll: () => [button] } : null
  };
  const button = { ...box, innerText: '搜索', getAttribute: () => null, click: () => events.push('click') };
  class Input {
    type = 'search';
    isConnected = true;
    get value() { return value; }
    set value(next: string) { value = next; }
    getAttribute() { return ''; }
    focus() {}
    dispatchEvent(event: Event) { events.push(event.type); }
  }
  const field = Object.assign(new Input(), box);
  const page = {
    location: new URL('https://www.example.com/'), document: {
      body: { innerText: '' }, querySelectorAll: (selector: string) => selector.startsWith('input,') ? [field] : []
    }, getComputedStyle: () => ({}), HTMLInputElement: Input, InputEvent: Event, Event, setTimeout
  };
  const script = videoSearchScript(keyword, ['example.com']);
  assert.equal((await vm.runInNewContext(script, page)).submitted, true);
  assert.equal(value, keyword);
  assert.deepEqual(events, ['input', 'change', 'click']);
  assert.equal(page.location.href, 'https://www.example.com/');
  const form = {
    querySelectorAll: () => [button],
    requestSubmit: () => assert.fail('应优先使用同一表单中位于输入框外层的搜索按钮')
  };
  field.closest = (selector: string) => selector === 'form' ? form : selector.startsWith('form,') ? { querySelectorAll: () => [] } : null;
  events.length = 0;
  assert.equal((await vm.runInNewContext(script, page)).submitted, true);
  assert.deepEqual(events, ['input', 'change', 'click']);
  page.document.body.innerText = '请完成安全验证';
  assert.match((await vm.runInNewContext(script, page)).error, /验证/);
  page.location = new URL('https://other.example.org/');
  assert.match((await vm.runInNewContext(script, page)).error, /离开/);
  assert.equal(events.length, 3);
});

test('小红书搜索兼容 Shadow DOM 和 textarea 搜索框，并识别安全限制', async () => {
  const keyword = '护膝';
  const events: string[] = [];
  class Textarea {
    private storedValue = '';
    get value() { return this.storedValue; }
    set value(next: string) { this.storedValue = next; }
    isConnected = true;
    getBoundingClientRect() { return { width: 260, height: 36, top: 80 }; }
    matches(selector: string) { return selector.includes('textarea'); }
    closest(selector: string) { return selector.includes('form') ? { querySelector: () => null, querySelectorAll: () => [button], matches: () => false, method: 'post', requestSubmit: () => events.push('submit') } : null; }
    focus() {}
    dispatchEvent(event: Event) { events.push(event.type); }
    getAttribute(name: string) { return name === 'placeholder' ? '搜索笔记' : null; }
  }
  const field = new Textarea();
  const button = { getBoundingClientRect: () => ({ width: 40, height: 30, top: 80 }),
    matches: (selector: string) => !selector.includes(':disabled') && !selector.includes('aria-disabled'),
    closest: () => null,
    getAttribute: () => null, innerText: '搜索', title: '', click: () => events.push('click') };
  const root = { querySelectorAll: (selector: string) => selector.startsWith('input, textarea') ? [field] :
    /button|role="button"|search/i.test(selector) ? [button] : [] };
  const page = {
    location: new URL('https://www.xiaohongshu.com/explore'), document: {
      body: { innerText: '' }, querySelectorAll: (selector: string) => selector === '*' ? [{ shadowRoot: root }] : []
    }, getComputedStyle: () => ({}), HTMLInputElement: class {}, HTMLTextAreaElement: Textarea,
    InputEvent: Event, KeyboardEvent: Event, Event, setTimeout
  };
  assert.equal((await vm.runInNewContext(videoSearchScript(keyword, ['xiaohongshu.com']), page)).submitted, true);
  assert.equal(field.value, keyword);
  assert.deepEqual(events, ['input', 'change', 'click']);
  page.document.body.innerText = '安全限制 当前网络存在风险';
  assert.match((await vm.runInNewContext(videoSearchScript(keyword, ['xiaohongshu.com']), page)).error, /验证/);
});

test('作品详情只接受同一作品，拒绝重定向的推荐视频和不同分集', context => {
  const { registry } = environment(context);
  const localized = 'https://www.bilibili.com/zh-Hans/video/BV123/';
  assert.ok(matchesSelectedWork(registry.get('bilibili'), 'https://www.bilibili.com/video/BV123', localized));
  assert.ok(!matchesSelectedWork(registry.get('bilibili'), 'https://www.bilibili.com/video/BV456', localized));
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
  const cards = new Map<string, VideoSearchPage['cards']>();
  const details = new Map<string, CollectionPage>();
  const redirects = new Map<string, string>();
  const collector = new VideoCollector(directory, registry, {
    async search(platform, query) {
      if (platform === 'shipinhao') throw new Error('请登录');
      searches.push(`${platform} ${query}`);
      return cards.get(platform) ?? [];
    },
    async inspectCollection(_platform, url, _ready, _script, _timeout, consume) {
      inspected.push(url);
      await consume(redirects.get(url) ?? url, details.get(url) ?? {}, async (source, options) => {
        assert.equal(options.credentials, 'omit');
        assert.equal(options.redirect, 'error');
        media.push(source);
        if (source.endsWith('/missing.mp4')) return new Response(null, { status: 404 });
        if (source.endsWith('/restricted.mp4')) return new Response(null, { status: 403 });
        return new Response(mediaFile(), { headers: { 'content-type': 'video/mp4' } });
      });
    }
  });
  const pick = (platform: string, index: number) => collector.toggle(platform, {
    title: `作品 ${index}`, url: new URL(`/video/${index}`, registry.get(platform).home).href
  });
  return { collector, details, media, inspected, searches, directory, registry, pick, redirects, cards };
}

test('自定义网页只读取选中播放器，拒绝的域名在同一批只询问一次，重试重新确认', async context => {
  const { directory, registry } = environment(context);
  const config = registry.save(input);
  const prompts: string[] = [];
  const calls: string[] = [];
  let allow = false;
  let playerKey = '11111111111111';
  const collector = new VideoCollector(directory, registry, {
    async search() { return []; },
    async confirmMediaHost(_platform, host) { prompts.push(host); return allow; },
    async inspectCollection(_platform, url, _ready, _script, _timeout, consume) {
      await consume(url, { playerKey, copyText: '已读取正文', media: [
        'http://example.org/test.mp4', 'https://127.0.0.1/test.mp4', 'https://cdn.example.org/clip.mp4'
      ] }, async source => {
        calls.push(source);
        return new Response(mediaFile(), { headers: { 'content-type': 'video/mp4' } });
      });
    }
  });
  collector.setPicker(true);
  for (const url of [config.home, config.home + 'episode']) {
    collector.toggle(config.id, { title: '视频', playerKey, url });
  }
  const ids = collector.selection().map(item => item.id);
  const result = await collector.collect(ids, () => {});
  assert.ok(result.every(item => item.status === 'video-unavailable' && item.copyPath && /未允许/.test(item.error)));
  assert.deepEqual(calls, []);
  assert.deepEqual(prompts, ['cdn.example.org']);
  playerKey = '22222222222222';
  allow = true;
  const [changed] = await collector.retry(ids[0], () => {});
  assert.match(changed.error, /重新锚定/);
  assert.deepEqual(calls, []);
  playerKey = '11111111111111';
  const [saved] = await collector.retry(ids[0], () => {});
  assert.equal(saved.status, 'collected', saved.error);
  assert.deepEqual(calls, ['https://cdn.example.org/clip.mp4']);
  assert.deepEqual(prompts, ['cdn.example.org', 'cdn.example.org']);
});

test('自定义网页的 HLS 分片跨域先确认，拒绝时不请求分片或留下临时文件', async context => {
  const { directory } = environment(context);
  const calls: string[] = [];
  const url = 'https://videos.example.org/movie.m3u8';
  await assert.rejects(saveCollectionVideo(url, path.join(directory, 'test'), async source => {
    calls.push(source);
    return new Response('#EXTM3U\n#EXTINF:1,\nhttps://other.example.org/clip.ts\n#EXT-X-ENDLIST');
  }, {
    hosts: ['videos.example.org'], approve: async host => host === 'videos.example.org',
    remux: async () => assert.fail('不应合并未授权的分片')
  }), /未允许/);
  assert.deepEqual(calls, [url]);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('网络层只记录本页面已返回的媒体，换页清空，主清单保持在前', () => {
  let respond = (_details: object) => {};
  let requests = 0;
  const webRequest = { onResponseStarted: (_filter: object, listener: typeof respond) => { respond = listener; requests++; } };
  const page = (id: number) => {
    const events = new Map<string, (details?: object) => void>();
    const on = (name: string, listener: () => void) => events.set(name, listener);
    return { events, contents: { id, on, once: on, session: { webRequest } } as unknown as Parameters<typeof captureMedia>[0] };
  };
  const [first, second] = [page(901), page(902)];
  captureMedia(first.contents);
  captureMedia(second.contents);
  assert.equal(requests, 2);
  const load = (url: string, type: string, statusCode = 200, webContentsId = 901) => respond({
    url, statusCode, webContentsId, resourceType: 'xhr', responseHeaders: { 'Content-Type': [type] }
  });
  const main = 'https://cdn.example.org/main.m3u8?token=1';
  const child = 'https://cdn.example.org/720';
  load(main, 'application/vnd.apple.mpegurl');
  load(child, 'application/x-mpegURL; charset=utf-8');
  load(main, 'application/vnd.apple.mpegurl');
  load('https://cdn.example.org/denied.m3u8', 'application/vnd.apple.mpegurl', 403);
  load('https://cdn.example.org/api', 'application/json');
  load('https://cdn.example.org/other.m3u8', 'application/vnd.apple.mpegurl', 200, 902);
  for (let index = 0; index < 500; index++) load(`https://cdn.example.org/${index}.m4s`, 'video/mp4', 206);
  assert.deepEqual(capturedManifests(first.contents), [main, child]);
  assert.deepEqual(capturedManifests(second.contents), ['https://cdn.example.org/other.m3u8']);
  const media = vm.runInNewContext(withNetworkMedia(first.contents, 'networkMedia'), {});
  assert.equal(media.length, 400);
  assert.deepEqual({ ...media.at(-1) }, {
    name: 'https://cdn.example.org/499.m4s', initiatorType: 'fetch', responseStatus: 206, contentType: 'video/mp4'
  });
  first.events.get('did-start-navigation')?.({ isMainFrame: true, isSameDocument: true });
  assert.equal(capturedManifests(first.contents).length, 2);
  first.events.get('did-start-navigation')?.({ isMainFrame: true, isSameDocument: false });
  assert.deepEqual(capturedManifests(first.contents), []);
  second.events.get('destroyed')?.();
  assert.deepEqual(capturedManifests(second.contents), []);
});

test('网页播放器只给出 Blob 时用捕获的点播清单下载，时长不符或可能缺声音时不保存', async context => {
  const { directory, registry } = environment(context);
  const platform = registry.save(input);
  const page = 'https://www.example.com/watch/1';
  const origin = 'https://media.example.com';
  const files = new Map([
    [`${origin}/ad.m3u8`, '#EXTM3U\n#EXTINF:5,\nad.ts\n#EXT-X-ENDLIST'],
    [`${origin}/main.m3u8`, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\nlist.m3u8'],
    [`${origin}/list.m3u8`, '#EXTM3U\n#EXTINF:12,\na.ts\n#EXT-X-ENDLIST'],
    [`${origin}/a.ts`, 'part']
  ]);
  let manifests: string[] = [];
  const calls: string[] = [];
  const collector = new VideoCollector(directory, registry, {
    async search() { return []; },
    async inspectCollection(_platform, url, _ready, _script, _timeout, consume) {
      await consume(url, { title: '网页视频', copyText: '文案', media: ['blob:https://www.example.com/player'], seconds: 12.1, manifests },
        async source => {
          calls.push(source);
          if (source.startsWith('blob:')) throw new UnreadableBlob('播放器未提供可读取的完整音画');
          return new Response(files.get(source), { headers: { 'content-type': source.endsWith('.ts') ? 'video/mp2t' : 'application/x-mpegurl' } });
        });
    }
  }, directory, async (_source, _format, target) => fs.writeFileSync(target, mediaFile()));
  collector.setPicker(true);
  collector.toggle(platform.id, { title: '网页视频', url: page });
  const [{ id }] = collector.selection();
  const run = async (names: string[]) => {
    manifests = names.map(name => `${origin}/${name}`);
    calls.length = 0;
    return (await collector.collect([id], () => {}))[0];
  };
  assert.match((await run(['ad.m3u8'])).error, /时长不一致/);
  assert.match((await run(['ad.m3u8', 'list.m3u8'])).error, /缺少声音/);
  assert.ok(!calls.some(url => url.endsWith('.ts')));
  const saved = await run(['ad.m3u8', 'main.m3u8', 'list.m3u8']);
  assert.equal(saved.status, 'collected', saved.error);
  assert.equal(calls.at(-1), `${origin}/a.ts`);
});

test('搜索列表跨平台去重，按指标降序取前 N 条，未知值不参与最低值筛选', async context => {
  const { collector, cards, inspected } = fixture(context);
  const stats = { heat: 152, heatSource: '互动' as const, likes: 100, comments: 52, favorites: null };
  cards.set('douyin', [
    { title: '甲', url: 'https://www.douyin.com/video/1', stats },
    { title: '重复', url: 'https://www.douyin.com/search/test?modal_id=1', stats },
    { title: '站外', url: 'https://other.example/video/1', stats },
    { title: '乙', url: 'https://www.douyin.com/video/2', stats: { ...stats, likes: 0, comments: 20, favorites: 4 } }
  ]);
  cards.set('bilibili', [{ title: '丙', url: 'https://www.bilibili.com/video/BV01',
    stats: { ...stats, likes: null, heat: 20000, heatSource: '播放', comments: 110, favorites: 0 } }]);
  const results = await collector.search(['douyin', 'bilibili', 'shipinhao'], '测试');
  assert.match(results[2].error, /登录/);
  const rows = results.flatMap(result => result.rows);
  assert.deepEqual(rows.map(row => row.title), ['甲', '乙', '丙']);
  assert.deepEqual(filterVideoResults(rows, 'heat', null, 2).map(row => row.title), ['丙', '甲']);
  assert.deepEqual(filterVideoResults(rows, 'likes', null, 3).map(row => row.title), ['甲', '乙', '丙']);
  assert.deepEqual(filterVideoResults(rows, 'comments', 52, 10).map(row => row.title), ['丙', '甲']);
  assert.deepEqual(filterVideoResults(rows, 'favorites', 0, 10).map(row => row.title), ['乙', '丙']);
  assert.deepEqual(inspected, []);
  assert.deepEqual(collector.selection(), []);
});

test('多平台均衡显示保留互动量较低的作品，名额可回流，仍尊重最低值和总条数', async context => {
  const { collector, cards } = fixture(context);
  const stats = { heat: 300, heatSource: '互动' as const, likes: 300, comments: null, favorites: null };
  cards.set('bilibili', Array.from({ length: 24 }, (_, i) => ({
    title: 'B' + i, url: 'https://www.bilibili.com/video/BV' + i,
    stats: { ...stats, heat: 200000 - i, heatSource: '播放' as const }
  })));
  cards.set('douyin', [{ title: '抖音', url: 'https://www.douyin.com/video/1', stats }]);
  cards.set('xiaohongshu', [{ title: '小红书', url: 'https://www.xiaohongshu.com/explore/sea',
    stats: { ...stats, heat: null, heatSource: null, likes: null } }]);
  const rows = (await collector.search(['douyin', 'xiaohongshu', 'bilibili'], '海边')).flatMap(result => result.rows);
  assert.ok(filterVideoResults(rows, 'heat', null, 20).every(row => row.platform === 'bilibili'));
  const visible = filterVideoResults(rows, 'heat', null, 20, true);
  assert.equal(visible.length, 20);
  assert.deepEqual(visible.slice(-3).map(row => row.title), ['B17', '抖音', '小红书']);
  assert.deepEqual(filterVideoResults(rows, 'heat', 1, 3, true).map(row => row.title), ['B0', 'B1', '抖音']);
  assert.deepEqual(filterVideoResults(rows, 'heat', null, 1, true).map(row => row.title), ['B0']);
});

test('补读未读到视频的平台只接收本轮关键词，保留已有结果且不会重复添加', async context => {
  assert.equal(isVideoSearchPage('douyin', 'https://www.douyin.com/search/海边?type=video', '海边'), true);
  assert.equal(isVideoSearchPage('douyin', 'https://www.douyin.com/search/其他?keyword=海边', '海边'), false);
  assert.equal(isVideoSearchPage('xiaohongshu', 'https://www.xiaohongshu.com/search_result_ai?keyword=海边', '海边'), true);
  assert.equal(isVideoSearchPage('xiaohongshu', 'https://www.xiaohongshu.com/search_result/id?keyword=海边', '海边'), false);
  const { collector, cards } = fixture(context);
  const stats = { heat: null, heatSource: null, likes: null, comments: null, favorites: null };
  cards.set('bilibili', [{ title: '甲', url: 'https://www.bilibili.com/video/BV02', stats }]);
  const [first, empty] = await collector.search(['bilibili', 'douyin'], '海边');
  assert.deepEqual(empty.rows, []);
  cards.set('douyin', [{ title: '乙', url: 'https://www.douyin.com/video/1', stats }]);
  await assert.rejects(collector.search(['douyin'], '旧关键词', true), /失效/);
  await assert.rejects(collector.search(['xiaohongshu'], '海边', true), /失效/);
  const [added] = await collector.search(['douyin'], '海边', true);
  assert.deepEqual(collector.searchRows([first.rows[0].id, added.rows[0].id]).map(row => row.title), ['甲', '乙']);
  assert.deepEqual((await collector.search(['douyin'], '海边', true))[0].rows, []);
  collector.clear('douyin');
  await assert.rejects(collector.search(['douyin'], '海边', true), /失效/);
});

test('只批量采集本次搜索勾选的作品，不混入网页锚点；搜索更新、平台重置后旧结果失效', async context => {
  const { collector, cards, inspected, details, pick } = fixture(context);
  const stats = { heat: null, heatSource: null, likes: null, comments: null, favorites: null };
  const first = { title: '甲', url: 'https://www.douyin.com/video/1', stats };
  const second = { title: '乙', url: 'https://www.bilibili.com/video/BV02', stats };
  cards.set('douyin', [first]);
  cards.set('bilibili', [second]);
  collector.setPicker(true);
  pick('douyin', 3);
  const [manual] = collector.selection();
  const results = await collector.search(['douyin', 'bilibili'], '测试');
  const [one, two] = results.flatMap(result => result.rows.map(row => row.id));
  const run = (ids: string[]) => collector.collect(ids, () => {}, 'results');
  assert.deepEqual(collector.searchRows([two, one, one]).map(item => item.title), ['乙', '甲']);
  assert.throws(() => collector.searchRows([]), /1–60/);
  assert.throws(() => collector.searchRows(Array(61).fill(one)), /1–60/);
  assert.throws(() => collector.searchRows([one, manual.id]), /失效/);
  await assert.rejects(run([]), /勾选/);
  await assert.rejects(run(Array(61).fill(one)), /勾选/);
  await assert.rejects(run([one, manual.id]), /失效/);
  await assert.rejects(collector.collect([two], () => {}), /失效/);
  assert.deepEqual(inspected, []);
  for (const card of [first, second]) details.set(card.url, { copyText: card.title, media: [`${card.url}.mp4`] });
  const saved = await run([two, one, one]);
  assert.deepEqual(saved.map(item => item.status), ['collected', 'collected']);
  assert.deepEqual(inspected, [second.url, first.url]);
  assert.deepEqual(collector.selection(), [manual]);
  collector.clear('bilibili');
  assert.throws(() => collector.searchRows([two]), /失效/);
  await assert.rejects(run([two]), /失效/);
  await collector.search(['shipinhao'], '新搜索');
  assert.throws(() => collector.searchRows([one]), /失效/);
  await assert.rejects(run([one]), /失效/);
});

test('跨平台站内搜索互不影响，锚点由每次点击产生，取消或移除后不能再下载', async context => {
  const { collector, registry, searches, pick } = fixture(context);
  const custom = registry.save(input);
  const results = await collector.search(['douyin', 'shipinhao', custom.id, 'douyin'], '  夏天 &  ?  ');
  assert.deepEqual(searches, ['douyin 夏天 &  ?', `${custom.id} 夏天 &  ?`]);
  assert.match(results[1].error, /登录/);
  await assert.rejects(collector.search(['douyin'], ' '), /关键词/);
  await assert.rejects(collector.search(['douyin'], 'a'.repeat(121)), /关键词/);
  pick('douyin', 1);
  assert.deepEqual(collector.selection(), []);
  collector.setPicker(true);
  pick('douyin', 1);
  pick('douyin', 2);
  pick('bilibili', 1);
  assert.equal(collector.pickerState('douyin')?.selected.length, 2);
  const original = collector.selection();
  collector.toggle('douyin', { url: 'https://www.douyin.com/search/q?modal_id=1', title: '已选作品' });
  collector.toggle('douyin', { url: 'https://evil.example/video/20', title: '无效' });
  await collector.search(['douyin'], '冬天');
  assert.deepEqual(collector.selection(), original.slice(1));
  collector.setPicker(false);
  assert.equal(collector.pickerState('douyin'), null);
  collector.remove([original[1].id]);
  assert.deepEqual(collector.selection(), original.slice(2));
  await assert.rejects(collector.collect([original[1].id], () => {}), /失效/);
  collector.clear('bilibili');
  assert.deepEqual(collector.selection(), []);
});

test('最多锚定 60 条，已满仍可取消', context => {
  const { collector, pick } = fixture(context);
  collector.setPicker(true);
  for (let index = 1; index <= 61; index++) pick('douyin', index);
  assert.equal(collector.selection().length, 60);
  pick('douyin', 1);
  assert.equal(collector.pickerState('douyin')?.remaining, 1);
});

test('跨平台搜索和选片不打开详情，确认后仅下载所选作品和同名 TXT，复用视频', async context => {
  const { collector, details, media, inspected, pick } = fixture(context);
  await collector.search(['douyin', 'bilibili'], '夏天');
  collector.setPicker(true);
  pick('douyin', 1);
  pick('bilibili', 2);
  const anchors = collector.selection();
  assert.deepEqual(inspected, []);
  assert.deepEqual(collector.list(), []);
  await assert.rejects(collector.collect([], () => {}), /勾选/);
  await assert.rejects(collector.collect([anchors[0].id, 'forged'], () => {}), /失效/);
  assert.deepEqual(inspected, []);
  const selected = anchors[1];
  details.set(selected.url, { title: '详细/标题', copyText: '一段文案\n第二行', media: ['https://cdn.bilivideo.com/video.mp4'] });
  const result = await collector.collect([selected.id, selected.id], progress => assert.equal(progress.total, 1));
  assert.deepEqual(inspected, [selected.url]);
  assert.equal(result[0].status, 'collected');
  assert.equal(result[0].copyText, '一段文案\n第二行');
  assert.ok(fs.existsSync(collector.videoPath(selected.id)));
  assert.equal(collector.copyPath(selected.id), collector.videoPath(selected.id).replace('.mp4', '.txt'));
  assert.equal(fs.readFileSync(collector.copyPath(selected.id), 'utf8'), '一段文案\n第二行\n');
  await collector.collect([selected.id], () => {});
  assert.equal(collector.list().length, 1);
  assert.equal(media.length, 1);
});

test('从搜索结果重选旧版采集的作品时，复用原记录及视频，补存同名 TXT', async context => {
  const { collector, directory, details, media } = fixture(context);
  const id = 'b'.repeat(64);
  const videoPath = path.join(directory, 'video-collection', `${id}.mp4`);
  fs.mkdirSync(path.dirname(videoPath));
  fs.writeFileSync(videoPath, mediaFile());
  fs.writeFileSync(path.join(directory, 'video-collection.json'), JSON.stringify([{
    id, platform: 'douyin', title: '旧作品', url: 'https://www.douyin.com/video/42',
    copyText: '上次的文案', videoPath, status: 'collected'
  }]));
  const url = 'https://www.douyin.com/search/key?modal_id=42';
  collector.setPicker(true);
  collector.toggle('douyin', { url, title: '新搜索结果' });
  assert.equal(collector.selection()[0].id, id);
  details.set(url, { media: ['https://www.douyin.com/new.mp4'] });
  const [row] = await collector.collect([id], () => {});
  assert.equal(row.status, 'collected');
  assert.equal(collector.list().length, 1);
  assert.equal(collector.videoPath(id), videoPath);
  assert.equal(collector.copyPath(id), videoPath.replace('.mp4', '.txt'));
  assert.equal(fs.readFileSync(collector.copyPath(id), 'utf8'), '上次的文案\n');
  assert.deepEqual(media, []);
});

test('遇到登录墙停止该平台，其他平台无直链时保留来源与文案，不下载站外内容', async context => {
  const { collector, details, media, inspected, pick } = fixture(context);
  collector.setPicker(true);
  for (const platform of ['douyin', 'bilibili']) for (const index of [1, 2]) pick(platform, index);
  const anchors = collector.selection();
  details.set(anchors[0].url, { barrier: '请登录' });
  details.set(anchors[2].url, { copyText: '可读文案', media: ['blob:video', 'https://outside.example.com/file.mp4'] });
  const items = await collector.collect(anchors.map(item => item.id), () => {});
  assert.equal(inspected.length, 3);
  assert.equal(inspected.includes(anchors[1].url), false);
  assert.deepEqual(items.map(item => item.status), ['failed', 'failed', 'video-unavailable', 'video-unavailable']);
  assert.equal(items[2].copyText, '可读文案');
  assert.equal(fs.readFileSync(collector.copyPath(items[2].id), 'utf8'), '可读文案\n');
  assert.equal(items[2].url, anchors[2].url);
  assert.deepEqual(media, []);
});

test('直链失败时尝试同源视频 Blob，拒绝站外 Blob 和错位详情，不把只有视频算成完整下载', async context => {
  const { collector, pick, details, media, redirects } = fixture(context);
  collector.setPicker(true);
  pick('douyin', 1);
  pick('douyin', 2);
  const [first, second] = collector.selection();
  const blob = 'blob:https://www.douyin.com/sample';
  details.set(first.url, { media: ['blob:https://outside.invalid/x', blob, 'https://www.douyin.com/missing.mp4'] });
  redirects.set(second.url, first.url);
  const results = await collector.collect([first.id, second.id], () => {});
  assert.deepEqual(media, ['https://www.douyin.com/missing.mp4', blob]);
  assert.equal(results[0].status, 'copy-unavailable');
  assert.ok(fs.existsSync(collector.videoPath(first.id)));
  assert.throws(() => collector.copyPath(first.id), /未找到/);
  assert.equal(results[1].status, 'failed');
  assert.match(results[1].error, /不一致/);
  details.set(first.url, { copyText: '补充文案' });
  assert.equal((await collector.collect([first.id], () => {}))[0].status, 'collected');
  assert.equal(media.length, 2);
});

test('播放源返回 403 后停止请求，保留标题且不把 TXT 当作视频保存成功', async context => {
  const { collector, details, media } = fixture(context);
  const url = 'https://www.douyin.com/video/567';
  const restricted = 'https://media.douyinvod.com/restricted.mp4';
  const title = '已读取到的作品标题 #示例';
  collector.setPicker(true);
  collector.toggle('douyin', { url, title });
  details.set(url, { media: [restricted, 'https://media.douyinvod.com/other.mp4', 'blob:https://www.douyin.com/sample'] });
  const [item] = await collector.collect([collector.selection()[0].id], () => {});
  assert.deepEqual(media, [restricted]);
  assert.equal(item.status, 'video-unavailable');
  assert.equal(item.videoPath, '');
  assert.match(item.error, /HTTP 403/);
  assert.doesNotMatch(item.error, /未读到作品文案/);
  assert.equal(item.copySource, 'title');
  assert.equal(fs.readFileSync(collector.copyPath(item.id), 'utf8'), `${title}\n`);
  assert.throws(() => collector.videoPath(item.id), /未找到/);
  assert.deepEqual(fs.readdirSync(path.dirname(collector.copyPath(item.id))).map(file => path.extname(file)), ['.txt']);
});

test('旧版 403 记录可离线补存标题，保留视频错误、时间和其他记录', context => {
  const { collector, directory, inspected, media } = fixture(context);
  const item = {
    id: 'a'.repeat(64), platform: 'douyin', platformLabel: '抖音', status: 'video-unavailable',
    url: 'https://www.douyin.com/video/432', title: '旧作品标题 #示例', description: '', copyText: '',
    collectedAt: '2026-12-13T12:12:10.789Z', videoPath: '', copyPath: '',
    error: '未读到作品文案。播放源限制访问，已停止抓取（HTTP 403）'
  };
  const second = { ...item, id: 'b'.repeat(64), title: '抖音视频 111', url: 'https://www.douyin.com/video/111' };
  fs.writeFileSync(path.join(directory, 'video-collection.json'), JSON.stringify([item, second]));
  const result = collector.saveCopy(item.id);
  assert.equal(result.copySource, 'title');
  assert.equal(result.collectedAt, item.collectedAt);
  assert.equal(result.status, 'video-unavailable');
  assert.equal(result.error, '播放源限制访问，已停止抓取（HTTP 403）');
  assert.equal(fs.readFileSync(collector.copyPath(item.id), 'utf8'), `${item.title}\n`);
  assert.deepEqual(collector.saveCopy(item.id), result);
  assert.throws(() => collector.saveCopy(second.id), /未读到/);
  assert.deepEqual(collector.list()[1], second);
  assert.deepEqual(inspected, []);
  assert.deepEqual(media, []);
});

test('重启后可单独重试一条历史作品，保留其他选择并补齐同名视频和正文', async context => {
  const { collector, directory, details, inspected, media, pick } = fixture(context);
  const id = 'c'.repeat(64);
  const url = 'https://www.douyin.com/video/4321';
  const record = {
    id, url, platform: 'douyin', platformLabel: '抖音', status: 'video-unavailable',
    title: '旧作品标题', copyText: '', error: '播放源限制访问，已停止抓取（HTTP 403）'
  };
  const outside = { ...record, id: 'd'.repeat(64), url: 'https://outside.invalid/video/4321' };
  fs.writeFileSync(path.join(directory, 'video-collection.json'), JSON.stringify([record, outside]));
  const original = collector.saveCopy(id);
  await assert.rejects(collector.retry('unknown', () => {}), /未找到采集记录/);
  await assert.rejects(collector.retry(outside.id, () => {}), /地址已失效/);
  assert.deepEqual(inspected, []);
  collector.setPicker(true);
  pick('bilibili', 2);
  const before = collector.selection();
  const playback = 'https://media.douyinvod.com/work.mp4';
  details.set(url, { copyText: '原作正文', media: [playback] });
  const [saved] = await collector.retry(id, state => assert.equal(state.total, 1));
  assert.equal(saved.status, 'collected', saved.error);
  assert.deepEqual(collector.selection(), before);
  assert.deepEqual(inspected, [url]);
  assert.deepEqual(media, [playback]);
  assert.equal(collector.list().length, 2);
  assert.equal(saved.id, id);
  assert.equal(saved.copySource, undefined);
  assert.equal(saved.copyPath, original.copyPath);
  assert.equal(fs.readFileSync(collector.copyPath(id), 'utf8'), '原作正文\n');
  assert.equal(collector.videoPath(id).replace(/\.mp4$/, '.txt'), saved.copyPath);
});

test('确认后只抓取播放源，合并未加密点播分片，报告进度并清理中间文件', async context => {
  const { directory, registry } = environment(context);
  const origin = 'https://media.douyinvod.com';
  const main = `${origin}/work/index.m3u8`;
  const calls: string[] = [];
  const progress: number[] = [];
  const files = new Map([
    [main, '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=500\nhigh/list.m3u8'],
    [`${origin}/work/high/list.m3u8`, '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:1,\na.m4s\n#EXTINF:1,\n../b.m4s\n#EXT-X-ENDLIST'],
    [`${origin}/work/high/init.mp4`, 'init'], [`${origin}/work/high/a.m4s`, 'part1'], [`${origin}/work/b.m4s`, 'part2']
  ]);
  const collector = new VideoCollector(directory, registry, {
    async search() { return []; },
    async inspectCollection(_platform, url, _ready, _script, _timeout, consume) {
      await consume(url, {
        copyText: '作品正文', media: [`${origin}/download/42.mp4`, `${origin}/42.mp4?download=1`, main]
      }, async (source, options) => {
        calls.push(source);
        assert.equal(options.credentials, 'omit');
        assert.equal(options.redirect, 'error');
        assert.ok(files.has(source));
        return new Response(files.get(source), {
          headers: { 'content-type': source.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp4' }
        });
      });
    }
  }, directory, async (source, format, target) => {
    assert.equal(format, 'mov');
    assert.equal(fs.readFileSync(source, 'utf8'), 'initpart1part2');
    fs.writeFileSync(target, mediaFile());
  });
  collector.setPicker(true);
  collector.toggle('douyin', { title: '作品', url: 'https://www.douyin.com/video/42' });
  assert.deepEqual(calls, []);
  const [result] = await collector.collect(collector.selection().map(row => row.id), state => {
    if (state.segments) progress.push(state.segments.completed);
  });
  assert.equal(result.status, 'collected', result.error);
  assert.deepEqual(calls, [...files.keys()]);
  assert.deepEqual(progress, [0, 1, 2]);
  assert.equal(fs.readFileSync(collector.copyPath(result.id), 'utf8'), '作品正文\n');
  assert.deepEqual(fs.readdirSync(path.dirname(result.videoPath)).map(file => path.extname(file)).sort(), ['.mp4', '.txt']);
});

test('拒绝直播、加密清单和未授权域名，分片失败不会留下半成品', async context => {
  const { directory } = environment(context);
  const url = 'https://media.example.com/stream';
  for (const [playlist, expected, requestedPart] of [
    ['#EXTINF:2,\npart.ts', /直播/],
    ['#EXT-X-KEY:METHOD=AES-128,URI="key"\n#EXTINF:1,\na.ts\n#EXT-X-ENDLIST', /加密/],
    ['#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="key"\n#EXT-X-STREAM-INF:BANDWIDTH=2\nvideo.m3u8', /加密/],
    ['#EXTINF:1,\nfirst.ts\n#EXTINF:1,\nhttps://outside.invalid/test.ts\n#EXT-X-ENDLIST', /未允许/],
    ['#EXTINF:1,\nfile:///a.ts\n#EXT-X-ENDLIST', /未允许/],
    ['#EXTINF:1,\npart.ts\n#EXT-X-ENDLIST', /限制访问/, 'https://media.example.com/part.ts']
  ] as const) {
    const calls: string[] = [];
    await assert.rejects(saveCollectionVideo(url, path.join(directory, 'clip'), async target => {
      calls.push(target);
      if (target !== url) return new Response(null, { status: 403 });
      return new Response(`#EXTM3U\n${playlist}`, { headers: { 'content-type': 'application/x-mpegurl' } });
    }, {
      hosts: ['media.example.com'], remux: async () => assert.fail('不应合并不完整的媒体')
    }), expected);
    assert.deepEqual(calls, requestedPart ? [url, requestedPart] : [url]);
    assert.deepEqual(fs.readdirSync(directory), []);
  }
});

test('X 分轨清单拒绝其他作品、站外音轨和时长不一致的音轨，失败不留下文件', async context => {
  const { directory } = environment(context);
  const root = 'https://video.twimg.com/amplify_video/42/pl/';
  for (const [audio, expected] of [
    ['../../99/pl/audio.m3u8', /其他作品/],
    ['https://unrelated.example/audio.m3u8', /未允许/],
    ['audio.m3u8', /时长/]
  ] as const) {
    const playlist = `#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="${audio}"\n` +
      '#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=160x120,AUDIO="a"\nvideo.m3u8';
    const calls: string[] = [];
    await assert.rejects(saveCollectionVideo(root + 'master.m3u8', path.join(directory, 'clip'), async url => {
      calls.push(url);
      const seconds = url.endsWith('/audio.m3u8') ? 10 : 2;
      return new Response(url.endsWith('/master.m3u8') ? playlist :
        `#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:${seconds},\nchunk.m4s\n#EXT-X-ENDLIST`);
    }, { hosts: ['video.twimg.com'], remux: async () => assert.fail('不应合并不匹配的音轨') }), expected);
    assert.deepEqual(calls, (audio === 'audio.m3u8' ? ['master', 'video', 'audio'] : ['master']).map(name => root + name + '.m3u8'));
    assert.deepEqual(fs.readdirSync(directory), []);
  }
});

test('普通 Blob 可直接读取时只保存原视频，不请求播放器的其他资源', async context => {
  const { directory } = environment(context);
  const blob = 'blob:https://www.douyin.com/test';
  const playerMedia = { urls: ['https://media.douyinvod.com/picture'], seconds: 2, width: 160, height: 120 };
  const result = await saveCollectionVideo(blob, path.join(directory, 'clip'), async source => {
    assert.equal(source, blob);
    return new Response(mediaFile());
  }, { hosts: ['douyinvod.com'], playerMedia });
  assert.deepEqual(fs.readFileSync(result), mediaFile());
});

test('小红书锚定后将动态视频或音画分轨交给合并器，保留播放器校验信息，拒绝跨平台资源', async context => {
  const { directory, registry } = environment(context);
  const origin = 'https://www.xiaohongshu.com';
  const video = 'https://sns-video-qc.xhscdn.com/stream/video/clip';
  const audio = 'https://sns-video-qc.xhscdn.com/stream/audio/clip';
  const blob = `blob:${origin}/player`;
  const expected = { seconds: 18.2, width: 720, height: 960 };
  for (const urls of [[video], [video, audio], [video, 'https://other.douyinvod.com/clip']]) {
    const denied = urls.length === 2 && urls[1] !== audio;
    const requests: string[] = [];
    const collector = new VideoCollector(directory, registry, {
      async search() { return []; },
      async inspectCollection(_platform, url, _ready, _script, _timeout, consume) {
        await consume(url.replace('user/profile/owner', 'explore'), {
          media: [blob], copyText: '笔记正文', playerMedia: { ...expected, urls }
        }, async source => {
          requests.push(source);
          if (source === blob) throw new UnreadableBlob();
          return new Response(mediaFile(source === audio ? 'soun' : 'vide'));
        });
      }
    }, directory, async (source, format, target, player) => {
      assert.equal(format, 'mov');
      assert.deepEqual(fs.readFileSync(source), mediaFile());
      assert.deepEqual(player, { ...expected, second: urls.length === 2 ? `${target}.track1` : undefined });
      if (player?.second) assert.deepEqual(fs.readFileSync(player.second), mediaFile('soun'));
      fs.writeFileSync(target, mediaFile());
    }, async file => {
      assert.deepEqual(fs.readFileSync(file), mediaFile());
      return false;
    });
    collector.setPicker(true);
    collector.toggle('xiaohongshu', { title: '笔记', url: `${origin}/user/profile/owner/${denied ? 'blocked' : urls.length}` });
    const [item] = await collector.collect([collector.selection()[0].id], () => {});
    assert.deepEqual(requests, denied ? [blob] : [blob, ...urls]);
    assert.equal(item.status, denied ? 'video-unavailable' : 'collected', item.error);
    if (denied) assert.match(item.error, /来源/);
    else assert.deepEqual(fs.readFileSync(item.videoPath), mediaFile());
    assert.equal(fs.readFileSync(collector.copyPath(item.id), 'utf8'), '笔记正文\n');
  }
});

test('分轨下载前检查所有域名，未授权、不完整或合并失败时不留下无声成片和临时文件', async context => {
  const { directory } = environment(context);
  const blob = 'blob:https://www.douyin.com/test';
  const base = path.join(directory, 'clip');
  const picture = 'https://media.douyinvod.com/picture';
  const sound = 'https://media.douyinvod.com/sound';
  const player = { seconds: 112.4, width: 768, height: 576 };
  for (const [url, status, expected] of [
    ['https://other.invalid/sound', 200, /来源/], [sound, 403, /HTTP 403/], [sound, 206, /完整媒体/], [sound, 200, /合并失败/]
  ] as const) {
    const requests: string[] = [];
    let merged = false;
    await assert.rejects(saveCollectionVideo(blob, base, async source => {
      if (source === blob) throw new UnreadableBlob();
      requests.push(source);
      return source === picture ? new Response(mediaFile()) :
        new Response(mediaFile('soun'), { status, headers: { 'content-type': 'audio/mp4' } });
    }, {
      hosts: ['douyinvod.com'], playerMedia: { ...player, urls: [picture, url] },
      async remux(first, format, target, files) {
        merged = true;
        assert.equal(format, 'mov');
        assert.equal(files?.seconds, player.seconds);
        assert.deepEqual(fs.readFileSync(first), mediaFile());
        assert.deepEqual(fs.readFileSync(files!.second!), mediaFile('soun'));
        fs.writeFileSync(target, 'incomplete');
        throw new Error('合并失败');
      }
    }), expected);
    assert.deepEqual(requests, url === sound ? [picture, sound] : []);
    assert.equal(merged, url === sound && status === 200);
    assert.deepEqual(fs.readdirSync(directory), []);
  }
});

test('只接受包含整个文件的范围响应', async context => {
  const { directory } = environment(context);
  const video = mediaFile();
  const base = path.join(directory, 'range');
  const response = (last: number) => new Response(video, {
    status: 206, headers: { 'content-type': 'video/mp4', 'content-range': `bytes 0-${last}/${video.length}` }
  });
  await assert.rejects(saveCollectionVideo('https://example.com/test', base, async () => response(30)), /完整/);
  const file = await saveCollectionVideo('https://example.com/test', base, async () => response(video.length - 1));
  assert.deepEqual(fs.readFileSync(file), video);
});

test('作品页流式读取保留范围和拒绝状态，页面切换后不再请求', async context => {
  const { directory } = environment(context);
  const base = path.join(directory, 'clip');
  const page = 'https://www.douyin.com/video/42';
  const media = 'https://media.douyinvod.com/clip.mp4';
  let current = page;
  const bytes = mediaFile();
  const responses = [
    new Response(bytes, { status: 206, headers: { 'content-range': 'bytes 0-9/100' } }),
    new Response(null, { status: 403 }),
    new Response(bytes, { status: 206, headers: { 'content-range': `bytes 0-${bytes.length - 1}/${bytes.length}` } })
  ];
  let calls = 0;
  const world = vm.createContext({
    location: new URL(page), AbortSignal,
    fetch: async (url: string, options: RequestInit) => {
      ++calls;
      assert.equal(url, media);
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers, undefined);
      const response = responses.shift();
      if (!response) throw new TypeError('Failed to fetch');
      return response;
    }
  });
  const transport = pageMediaFetch({
    isDestroyed: () => false, getURL: () => current,
    async executeJavaScriptInIsolatedWorld(worldId, scripts) {
      assert.equal(worldId, 1025);
      return vm.runInContext(scripts[0].code, world);
    }
  }, page);
  await assert.rejects(saveCollectionVideo(media, base, transport), /完整媒体/);
  assert.equal(world.videoReader, undefined);
  await assert.rejects(saveCollectionVideo(media, base, transport), /HTTP 403/);
  assert.deepEqual(fs.readdirSync(directory), []);
  assert.deepEqual(fs.readFileSync(await saveCollectionVideo(media, base, transport)), bytes);
  assert.equal(world.videoReader, undefined);
  await assert.rejects(saveCollectionVideo(media, base, transport), RestrictedPlayback);
  current = 'https://www.douyin.com/video/43';
  await assert.rejects(saveCollectionVideo(media, base, transport), /已切换/);
  assert.equal(calls, 4);
});

test('拒绝 HTML、纯音频、残缺和超限的下载，临时文件不会被当作成片', async context => {
  const { directory } = environment(context);
  for (const response of [
    new Response('<html></html>', { headers: { 'content-type': 'video/mp4' } }),
    new Response('bad', { headers: { 'content-type': 'text/html' } }),
    new Response(mediaFile('soun'), { headers: { 'content-type': 'video/mp4' } }),
    new Response(mediaFile().subarray(0, -1), { headers: { 'content-type': 'video/mp4' } }),
    new Response('0000ftypisom', { headers: { 'content-type': 'video/mp4', 'content-length': '200' } }),
    new Response('0000ftypisom', { headers: { 'content-length': '600000000' } })
  ]) {
    await assert.rejects(saveCollectionVideo('https://example.com/test', path.join(directory, 'clip'), async () => response));
    assert.deepEqual(fs.readdirSync(directory), []);
  }
});
