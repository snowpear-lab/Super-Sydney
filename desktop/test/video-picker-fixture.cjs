const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

async function until(check, label, timeout = 4000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(35);
  }
  assert.fail(`等待超时：${label}`);
}

function press(contents, left, top) {
  for (const type of ['mouseDown', 'mouseUp']) {
    contents.sendInputEvent({ type, x: left, y: top, button: 'left', clickCount: 1 });
  }
}

async function verify() {
  const directory = app.getPath('userData');
  const { bindPickerNavigation } = require(path.join(directory, 'main/video-picker-navigation.cjs'));
  const window = new BrowserWindow({
    show: false, width: 960, height: 700,
    webPreferences: {
      preload: path.join(directory, 'preload/video-picker.js'),
      offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false
    }
  });
  const contents = window.webContents;
  const selections = [];
  const capture = bindPickerNavigation(contents, 'douyin', () => true);
  contents.setWindowOpenHandler(({ url }) => {
    capture(url);
    return { action: 'deny' };
  });
  contents.ipc.on('video-picker:toggle', (_event, card) => selections.push(card));
  contents.session.protocol.handle('https', () => new Response(`<!doctype html><meta charset="utf-8">
    <style>
      body { margin: 0; display: flex }
      li, article { display: block; width: 220px; height: 320px }
      img { display: block; width: 220px; height: 180px }
    </style>
    <li data-e2e="search-card-item" id="7461234567890123456">
      <div data-e2e="search-result-video"><img><span>2025</span><span>01:30</span></div>
      <div>不会提示词也能制作视频</div><a href="/user/123">@ 澜安AIGC</a> · 2天前
    </li>
    <li id="7461234567890123457"><img><div>相关搜索</div><a href="/search/AI">AI视频制作</a></li>
    <article data-e2e="search-card-item"><img><div data-e2e="video-desc">剪辑指南</div><div>@ 剪辑师 · 1天前</div></article>
    <li><img><span>03:31</span><div>第三条作品</div><a href="/video/7461234567890123458"></a></li>
    <script>
      window.openCount = 0;
      document.querySelector('article img').onclick = () => {
        window.openCount++;
        setTimeout(() => history.pushState({}, '', '?modal_id=7461234567890123470'), 80);
      };
    </script>
  `, { headers: { 'content-type': 'text/html' } }));
  await window.loadURL('https://www.douyin.com/search/AI?type=video');
  const render = async (code = '') => {
    await contents.executeJavaScript(`${code}
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);
  };
  const click = async (left, top = 22) => {
    const count = selections.length;
    press(contents, left + 26, top);
    await render();
    return selections[count];
  };
  const resolveClick = async left => {
    const count = selections.length;
    await click(left);
    await until(() => selections.length > count, '无链接卡片完成锚定');
    assert.equal(selections.length, count + 1);
    return selections[count];
  };
  const state = { platform: 'douyin', hosts: ['douyin.com'], selected: [], remaining: 60 };
  contents.send('video-picker:state', state);
  await render();
  const first = await click(0);
  assert.equal(first?.url, 'https://www.douyin.com/video/7461234567890123456');
  assert.equal(first.title, '不会提示词也能制作视频');
  assert.match(first.author, /澜安AIGC/);
  assert.equal(first.metrics, '2025');
  assert.equal(await click(220), undefined);
  const unlinked = await resolveClick(440);
  assert.equal(unlinked.url, 'https://www.douyin.com/video/7461234567890123470');
  assert.equal(unlinked.title, '剪辑指南');
  assert.equal(unlinked.author, '剪辑师');
  assert.equal(unlinked.description, '剪辑指南');
  await render(`history.replaceState({}, '', '?type=video');`);
  contents.send('video-picker:state', { ...state, selected: ['["7461234567890123470",null]'], remaining: 59 });
  await render();
  assert.equal((await click(440))?.url, unlinked.url);
  assert.equal(await contents.executeJavaScript('window.openCount'), 1);
  contents.send('video-picker:state', state);
  await render(`document.body.insertAdjacentHTML('beforeend', '<header style="position:fixed;inset:0 0 auto;height:64px;background:black">固定搜索栏</header>');`);
  assert.equal(await click(0), undefined);
  assert.equal((await click(0, 86))?.url, first.url);
  await render(`document.querySelector('header').remove();`);
  await render(`document.querySelector('article').setAttribute('data-aweme-id', '7461234567890123459');`);
  assert.equal((await click(440))?.url, 'https://www.douyin.com/video/7461234567890123459');
  assert.equal((await click(660))?.title, '第三条作品');
  await render(`document.querySelector('li').id = '7461234567890123460';`);
  assert.equal((await click(0))?.url, 'https://www.douyin.com/video/7461234567890123460');
  await render(`
    history.pushState({}, '', '?modal_id=7461234567890123461');
    document.body.insertAdjacentHTML('beforeend', '<div role="dialog" style="position:fixed;left:220px;top:0"><video width="500" height="400"></video><h1>弹窗中的作品</h1></div>');
  `);
  const detail = await click(220);
  assert.equal(detail?.url, 'https://www.douyin.com/video/7461234567890123461');
  assert.equal(detail.title, '弹窗中的作品');
  assert.equal(await click(0), undefined);
  await render(`
    history.replaceState({}, '', '?type=video');
    document.body.innerHTML = '<article><img src="/cover.jpg"><div>02:41</div><div>新窗作品</div><div>@ 作者</div></article>' +
      '<article><img><div>01:10</div><div>跳转作品</div></article>' +
      '<article><img><div>02:05</div><div>弹层作品</div></article>' +
      '<article><img><div>04:01</div><div>需要登录</div></article>';
    window.cards = document.querySelectorAll('article');
    cards[0].onclick = () => window.open('/video/7461234567890123471', '_blank');
    cards[1].onclick = () => location.assign('/video/7461234567890123472');
    cards[2].onclick = () => document.body.insertAdjacentHTML('beforeend',
      '<div role="dialog" data-aweme-id="7461234567890123473" style="position:fixed;top:0;left:0"><video width="500" height="400"></video></div>');
    cards[3].onclick = () => {
      document.body.insertAdjacentHTML('beforeend', '<div class="login-modal" style="position:fixed">扫码登录</div>');
      history.pushState({}, '', '?modal_id=7461234567890123474');
    };
  `);
  const searchPage = contents.getURL();
  assert.equal((await resolveClick(0)).url, 'https://www.douyin.com/video/7461234567890123471');
  await render(`cards[0].replaceWith(cards[0].cloneNode(true));`);
  assert.equal((await click(0))?.url, 'https://www.douyin.com/video/7461234567890123471');
  assert.equal((await resolveClick(220)).url, 'https://www.douyin.com/video/7461234567890123472');
  assert.equal(contents.getURL(), searchPage);
  assert.equal((await resolveClick(440)).url, 'https://www.douyin.com/video/7461234567890123473');
  await render(`document.querySelector('[role="dialog"]').remove();`);
  const total = selections.length;
  await click(660);
  await render();
  assert.equal(selections.length, total);
  await render(`
    history.replaceState({}, '', '?type=video');
    document.querySelector('.login-modal').remove();
    cards[3].onclick = () => window.open('https://example.org/video/123', '_blank');
  `);
  await click(660);
  await click(880, 140);
  await render();
  assert.equal(selections.length, total);
  await render(`
    cards[3].onclick = () => history.pushState({}, '', '/search/another');
  `);
  await click(660);
  await render(`history.pushState({}, '', '?modal_id=7461234567890123475');`);
  assert.equal(selections.length, total);
  await render(`
    history.replaceState({}, '', '?type=video');
    cards[3].onclick = () => {
      cards[3].innerHTML = '<img><div>02:22</div><div>另一条作品</div>';
      cards[3].setAttribute('data-e2e-vid', '7461234567890123476');
    };
    cards[3].classList.add('ready');
  `);
  await click(660);
  await render();
  assert.equal(selections.length, total);
  assert.equal((await click(660))?.url, 'https://www.douyin.com/video/7461234567890123476');
  await render(`
    history.replaceState({}, '', '?type=video');
    document.body.innerHTML = \`
      <div id="waterfall_item_7461234567890123462" style="width:220px"><img><div>25.9万</div><div>08:50</div><div>瀑布流作品</div><div>@ 作者 · 12月2日</div></div>
      <article><img><a href="/search/AI?modal_id=7461234567890123462">同一作品</a></article>
      <article><img><a href="https://example.org/video/123">站外链接</a></article>
      <article data-video-id="7461234567890123463" aria-hidden="true"><img>隐藏的作品</article>
    \`;
  `);
  const waterfall = await click(0);
  assert.equal(waterfall?.url, 'https://www.douyin.com/video/7461234567890123462');
  assert.equal(waterfall.title, '瀑布流作品');
  assert.equal(waterfall.author, '作者');
  assert.equal(waterfall.metrics, '25.9万');
  for (const left of [220, 440, 660]) assert.equal(await click(left), undefined);
  contents.send('video-picker:state', { ...state, remaining: 0 });
  await render();
  assert.equal(await click(0), undefined);
  contents.send('video-picker:state', { ...state, remaining: 0, selected: ['["7461234567890123462",null]'] });
  await render();
  assert.equal((await click(0))?.url, waterfall.url);
  await render(`document.body.insertAdjacentHTML('beforeend', '<div class="login-modal" style="position:fixed">扫码登录</div>');`);
  assert.equal(await click(0), undefined);
  contents.send('video-picker:state', { ...state, platform: 'bilibili', hosts: ['bilibili.com'] });
  await render(`document.body.innerHTML = '<article class="bili-video-card"><a href="https://www.bilibili.com/video/BV123?p=2"><h3>B站分集</h3></a></article>';`);
  assert.equal((await click(0))?.url, 'https://www.bilibili.com/video/BV123?p=2');
  contents.session.protocol.unhandle('https');
  await verifyDownload(directory);
  window.destroy();
}

async function verifyDownload(directory) {
  const timeout = setTimeout(() => {
    console.error('采集窗口测试超时', inspected, requested, view.state());
    app.exit(1);
  }, 28000);
  const { VideoPlatformRegistry } = require(path.join(directory, 'main/video-platforms.cjs'));
  const { VideoPublisherView } = require(path.join(directory, 'main/video-publisher-view.cjs'));
  const { registerVideoCollectorIpc } = require(path.join(directory, 'main/video-collector.cjs'));
  const sample = path.join(directory, 'sample.mp4');
  const source = 'https://www.douyin.com/video/7461234567890123480';
  const media = 'https://media.douyinvod.com/sample.mp4';
  const restricted = 'https://media.douyinvod.com/restricted.mp4';
  const refreshed = 'https://media.douyinvod.com/refreshed.mp4';
  const retryPage = 'https://www.douyin.com/video/7461234567890123482';
  const splitPage = 'https://www.douyin.com/video/7461234567890123483';
  const picture = 'https://media.douyinvod.com/picture.mp4';
  const sound = 'https://media.douyinvod.com/sound.mp4';
  const requested = [];
  const detached = [];
  const search = 'https://www.douyin.com/search/edit';
  app.setPath('downloads', directory);
  const window = new BrowserWindow({
    show: false, width: 1080, height: 750, opacity: 0, skipTaskbar: true,
    webPreferences: {
      preload: path.join(directory, 'preload/preload.js'),
      sandbox: true, contextIsolation: true, backgroundThrottling: false
    }
  });
  const log = details => {
    if (details.level === 'error') console.error(details.message);
  };
  app.on('web-contents-created', (_event, contents) => contents.on('console-message', log));
  window.webContents.on('console-message', log);
  const registry = new VideoPlatformRegistry(directory);
  const ctx = { dataDir: directory, window: () => window, lastPages: { get: () => search, set() {}, forget() {} } };
  const view = new VideoPublisherView(ctx, registry, 'video-collect');
  registerVideoCollectorIpc(ctx, registry, new VideoPublisherView(ctx, registry), view);
  const inspected = [];
  const platform = session.fromPartition(registry.get('douyin').partition);
  platform.protocol.handle('https', request => {
    if ([media, restricted, refreshed, picture, sound].includes(request.url)) {
      requested.push(request.url);
      const headers = { 'access-control-allow-origin': 'https://www.douyin.com', 'timing-allow-origin': '*', 'content-type': 'video/mp4' };
      if (request.url === restricted || request.referrer !== 'https://www.douyin.com/') {
        return new Response(null, { status: 403, headers });
      }
      const file = [picture, sound].includes(request.url) ? path.join(directory, path.basename(request.url)) : sample;
      return fs.existsSync(file) ? new Response(fs.readFileSync(file), { headers }) : new Response(null, { status: 404, headers });
    }
    if (![source, search, retryPage, splitPage].includes(request.url)) return new Response(null, { status: 404 });
    inspected.push(request.url);
    const page = request.url === splitPage ? `
      <main class="video_7461234567890123483" data-e2e="player-container">
        <video width="500" height="320" autoplay muted></video><h1>分轨作品</h1>
      </main>
      <script>
        const source = new MediaSource();
        document.querySelector('video').src = URL.createObjectURL(source);
        source.addEventListener('sourceopen', async () => {
          const audio = source.addSourceBuffer('audio/mp4; codecs="mp4a.40.2"');
          const video = source.addSourceBuffer('video/mp4; codecs="avc1.42C01E"');
          for (const [url, buffer] of [['${sound}', audio], ['${picture}', video]]) {
            const bytes = await (await fetch(url)).arrayBuffer();
            const done = new Promise(resolve => buffer.addEventListener('updateend', resolve, { once: true }));
            buffer.appendBuffer(bytes);
            await done;
          }
          source.endOfStream();
        }, { once: true });
      </script>` : request.url === search ? `
      <style>body{display:flex}</style>
      <article style="width:240px;height:300px" onclick="window.open('${source}', '_blank')">
        <img style="width:240px;height:165px;display:block"><div>01:23</div><div>从卡片直接下载</div><div>@ 作者</div>
      </article>
      <article style="width:240px;height:300px" onclick="openModal('7461234567890123481', '${media}')">
        <img style="width:240px;height:165px;display:block"><div>02:31</div><div>从弹窗直接下载</div><div>@ 作者</div>
      </article>
      <article style="width:240px;height:300px" onclick="openModal('7461234567890123482', '${restricted}')">
        <img style="width:240px;height:165px;display:block"><div>02:15</div><div>只有卡片标题 #视频</div><div>@ 作者</div>
      </article>
      <article style="width:240px;height:300px" onclick="window.open('${splitPage}', '_blank')">
        <img style="width:240px;height:165px;display:block"><div>00:02</div><div>分轨作品</div><div>@ 作者</div>
      </article>
      <script>
        function openModal(id, playback) {
          history.pushState({}, '', '?modal_id=' + id);
          document.body.insertAdjacentHTML('beforeend', '<div role="dialog" data-aweme-id="' + id + '" style="position:fixed;inset:0">' +
            '<video width="500" height="250" preload="none" src="' + playback + '"></video>' +
            (playback === '${media}' ? '<div data-e2e="video-desc">弹窗文案</div>' : '') + '</div>');
        }
      </script>` : `
      <header><video width="10" height="10" preload="none" src="${restricted}"></video></header>
      <article><p>打开「抖音APP」扫一扫</p></article>
      <main><video width="500" height="320" preload="none" src="${request.url === retryPage ? refreshed : media}"></video>
      <div data-e2e="video-desc">这是作品的完整文案</div></main>`;
    return new Response(`<!doctype html><meta charset="utf-8">${page}`, { headers: { 'content-type': 'text/html' } });
  });
  session.defaultSession.protocol.handle('https', request => {
    detached.push(request.url);
    return new Response(null, { status: 403 });
  });
  const evaluate = code => window.webContents.executeJavaScript(code);
  const button = label => `Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '${label}')`;
  const activate = async label => {
    await until(() => evaluate(`!!${button(label)} && !${button(label)}.disabled`), label);
    await evaluate(`${button(label)}.click()`);
  };
  try {
    window.setIgnoreMouseEvents(true);
    window.showInactive();
    await window.loadURL('data:text/html,<style>.publisher-stage{height:400px}</style><body></body>');
    await evaluate(fs.readFileSync(path.join(directory, 'renderer/index.js'), 'utf8'));
    await activate('选择视频');
    await until(() => window.contentView.children.length && !view.state().loading && view.state().url === search, '加载采集网页');
    const contents = window.contentView.children[0].webContents;
    contents.debugger.attach();
    const clickAnchor = async (left = 30) => {
      await until(() => view.state().visible && !view.state().loading && contents.executeJavaScript(
        `document.elementFromPoint(${left}, 28)?.parentElement === document.documentElement`), '显示卡片锚定按钮');
      await delay(80);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', {
          type, x: left, y: 28, button: 'left', clickCount: 1, buttons: type === 'mousePressed' ? 1 : 0
        });
      }
    };
    assert.ok(await evaluate(`${button('下载视频和文案')}.disabled`));
    await clickAnchor();
    await until(() => evaluate(`!!${button('核对已选 1')}`), '已选 1');
    assert.deepEqual(inspected, [search]);
    await clickAnchor();
    await until(() => evaluate(`!!${button('核对已选 0')}`), '再次点击取消选择');
    await clickAnchor();
    await activate('下载视频和文案');
    await until(() => evaluate(`!!${button('定位文案 TXT')}`), '写入视频文案');
    const [item] = await evaluate('window.sydney.listVideoCollection()');
    assert.deepEqual(inspected, [search, source]);
    assert.equal(item.url, source);
    assert.equal(item.author, '作者');
    assert.equal(fs.readFileSync(item.copyPath, 'utf8'), '这是作品的完整文案\n');
    if (fs.existsSync(sample)) {
      assert.equal(item.status, 'collected', item.error);
      assert.deepEqual(fs.readFileSync(item.videoPath), fs.readFileSync(sample));
      assert.equal(item.videoPath.replace(/\.mp4$/, '.txt'), item.copyPath);
      assert.ok(await evaluate(`!!${button('定位视频文件')}`));
      await activate('平台网页');
      await clickAnchor(270);
      await activate('下载视频和文案');
      await until(() => evaluate(`!!${button('采集记录 2')}`), '从当前作品弹窗直接采集');
      const [modalItem] = await evaluate('window.sydney.listVideoCollection()');
      assert.equal(modalItem.url, 'https://www.douyin.com/video/7461234567890123481');
      assert.equal(modalItem.status, 'collected', modalItem.error);
      assert.equal(fs.readFileSync(modalItem.copyPath, 'utf8'), '弹窗文案\n');
      assert.deepEqual(inspected, [search, source]);
      await activate('平台网页');
      await until(() => view.state().visible, '返回平台网页');
      await contents.executeJavaScript(`document.querySelector('[role="dialog"]').remove(); history.replaceState({}, '', '/search/edit');`);
      await clickAnchor(510);
      await activate('下载视频和文案');
      await until(() => evaluate(`!!${button('重试此条')}`), '显示受限视频的重试操作');
      const [failed] = await evaluate('window.sydney.listVideoCollection()');
      assert.deepEqual(inspected, [search, source]);
      assert.deepEqual(requested, [media, media, restricted]);
      assert.equal(failed.status, 'video-unavailable');
      assert.match(failed.error, /HTTP 403/);
      assert.equal(failed.copySource, 'title');
      assert.equal(fs.readFileSync(failed.copyPath, 'utf8'), '只有卡片标题 #视频\n');
      assert.ok(await evaluate(`document.body.innerText.includes('已用作品标题保存 TXT')`));
      await activate('重试此条');
      await until(() => evaluate(`!!${button('待确认 0')} && !${button('重试此条')}`), '刷新详情后直接下载并移除待确认锚点');
      assert.deepEqual(inspected, [search, source, retryPage]);
      assert.deepEqual(requested, [media, media, restricted, refreshed]);
      assert.deepEqual(detached, []);
      assert.equal((await evaluate('window.sydney.listVideoCollection()')).length, 3);
      const [retried] = await evaluate('window.sydney.listVideoCollection()');
      assert.equal(retried.id, failed.id);
      assert.equal(retried.status, 'collected', retried.error);
      assert.equal(retried.copyPath, failed.copyPath);
      assert.deepEqual(fs.readFileSync(retried.videoPath), fs.readFileSync(sample));
      await activate('平台网页');
      await until(() => view.state().visible, '返回选片页');
      await contents.executeJavaScript(`document.querySelector('[role="dialog"]').remove(); history.replaceState({}, '', '/search/edit');`);
      await clickAnchor(750);
      await activate('下载视频和文案');
      await until(() => evaluate(`!!${button('采集记录 4')}`), '下载动态播放器的画面和声音', 12000);
      const [split] = await evaluate('window.sydney.listVideoCollection()');
      assert.equal(split.url, splitPage);
      assert.equal(split.status, 'collected', `${split.error} ${JSON.stringify(requested)}`);
      assert.deepEqual(requested.slice(4), [sound, picture, sound, picture]);
      assert.deepEqual(detached, []);
      const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries',
        'stream=codec_type,width,height:format=duration', '-of', 'json', split.videoPath], { encoding: 'utf8' }));
      assert.deepEqual(probe.streams.map(stream => stream.codec_type), ['video', 'audio']);
      assert.equal(probe.streams[0].width, 160);
      assert.ok(Math.abs(Number(probe.format.duration) - 2) < 0.1);
      assert.ok(!fs.readdirSync(path.dirname(split.videoPath)).some(file => file.includes('.part')));
      const { remuxCollectedVideo } = require(path.join(directory, 'main/video-render.cjs'));
      const input = path.join(directory, 'picture.mp4');
      const rejected = path.join(directory, 'wrong.mp4');
      const expected = { width: 160, height: 120, seconds: 2 };
      await assert.rejects(remuxCollectedVideo(input, 'mov', rejected, expected), /未完整读取画面和声音/);
      await assert.rejects(remuxCollectedVideo(input, 'mov', rejected, { ...expected, second: input }), /同一作品/);
      await assert.rejects(remuxCollectedVideo(input, 'mov', rejected, { ...expected, seconds: 30 }), /时长或分辨率/);
      assert.equal(fs.existsSync(rejected), false);
      await activate('平台网页');
      await until(() => view.state().visible, '返回采集网页');
      await verifyXhs(registry, view, window, evaluate, sample);
      assert.deepEqual(detached, []);
    }
  } catch (error) {
    console.error(view.state(), inspected, await evaluate('document.title + document.body.innerText'));
    for (const child of window.contentView.children) {
      console.error(child.webContents.getURL(), child.getBounds(), await child.webContents.executeJavaScript(
        '[document.visibilityState,innerWidth,innerHeight,document.hasFocus(),document.activeElement.tagName,document.elementFromPoint(30,28)?.tagName]'
      ));
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    view.dispose();
    window.destroy();
    platform.protocol.unhandle('https');
    session.defaultSession.protocol.unhandle('https');
  }
}

async function verifyXhs(registry, view, window, evaluate, sample) {
  const config = registry.get('xiaohongshu');
  const platform = session.fromPartition(config.partition);
  const origin = 'https://www.xiaohongshu.com';
  const detail = `${origin}/search_result/abcd?source=card`;
  const unmarked = `${origin}/search_result/efgh?source=cover`;
  const photo = `${origin}/explore/photo`;
  const media = 'https://sns-video-qc.xhscdn.com/stream/video/clip';
  const requests = [];
  platform.protocol.handle('https', request => {
    requests.push(request.url);
    const url = new URL(request.url);
    if (request.url === media) {
      const headers = { 'content-type': 'video/mp4', 'access-control-allow-origin': origin };
      if (request.referrer !== `${origin}/`) return new Response(null, { status: 403, headers });
      return new Response(fs.readFileSync(sample), { headers });
    }
    const html = request.url === config.home ? '<textarea placeholder="写评论"></textarea>' :
      [detail, unmarked].includes(request.url) ? `<main class="note-container"><video width="400" height="300" preload="none" src="${media}"></video><p id="detail-desc">笔记正文</p></main>` :
      request.url === photo ? `<main class="note-container"><div class="swiper-wrapper"><img width="350" height="260"></div><p id="detail-desc">图文笔记</p></main>` :
      url.pathname === '/search_result' ? `
        <style>.results{display:flex}.results section{width:230px;height:280px}.cover,img{display:block;width:215px;height:195px}</style>
        <div class="results"><section class="note-item">
          <a href="/explore/abcd"></a><a class="cover" href="${detail}"><span class="playIcon"></span></a>
          <div class="title">视频笔记</div><a href="/user/profile/owner">作者主页</a>
        </section><section class="note-item">
          <a hidden href="/explore/efgh"></a><a class="cover" href="${unmarked}"><img></a>
          <div class="title">实习找继任</div><a href="/user/profile/owner">作者主页</a>
        </section><section class="note-card">
          <a class="cover" href="${photo}"><img></a><div class="title">城市街景</div>
        </section><section class="note-item"><a href="/search_result?keyword=other">大家都在搜</a></section></div>
        <header></header><script>
          const root = document.querySelector('header').attachShadow({mode:'open'});
          root.innerHTML = '<div class="input-box"><div role="searchbox"><input id="search-input" aria-label="搜索"></div><button class="search-icon" style="width:30px;height:30px"></button></div>';
          root.querySelector('button').onclick = () => history.pushState(null, '', '?keyword=' + encodeURIComponent(root.querySelector('input').value));
        </script>` : '';
    return new Response(`<!doctype html><meta charset="utf-8">${html}`, { headers: { 'content-type': 'text/html' } });
  });
  try {
    view.show(config.id);
    await until(() => !view.state().loading && view.state().url === config.home, '小红书首页');
    const search = keyword => evaluate(`window.sydney.searchVideoPlatforms(['xiaohongshu'], ${JSON.stringify(keyword)})`);
    const [fallback] = await search('夏天 & 海边');
    assert.equal(fallback.error, '');
    assert.equal(new URL(view.state().url).searchParams.get('keyword'), '夏天 & 海边');
    const [submitted] = await search('视频');
    assert.equal(submitted.error, '');
    assert.equal(new URL(view.state().url).searchParams.get('keyword'), '视频');
    assert.equal(requests.length, 2);
    await evaluate('window.sydney.setVideoPicker(true)');
    const contents = window.contentView.children[0].webContents;
    contents.debugger.attach();
    const hasButton = left => contents.executeJavaScript(`document.elementFromPoint(${left},28)?.parentElement === document.documentElement`);
    const click = async left => {
      await until(() => hasButton(left), `小红书锚定按钮 ${left}`);
      await delay(80);
      for (const type of ['mousePressed', 'mouseReleased']) {
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x: left, y: 28, button: 'left', clickCount: 1 });
      }
    };
    const anchors = () => evaluate('window.sydney.setVideoPicker(true)');
    await until(() => hasButton(32), '带播放标记的笔记');
    assert.equal(await hasButton(722), false);
    assert.equal(await hasButton(262), true, '没有播放图标的笔记也能点选核实');
    assert.equal(requests.length, 2, '选择前不打开任何笔记');
    await click(32);
    await until(async () => (await anchors()).length === 1, '锚定小红书视频笔记');
    const [anchor] = await anchors();
    assert.equal(anchor.url, detail);
    const [result] = await evaluate(`window.sydney.collectVideoSelection(['${anchor.id}'])`);
    assert.equal(result.status, 'collected', result.error);
    assert.deepEqual(fs.readFileSync(result.videoPath), fs.readFileSync(sample));
    assert.equal(fs.readFileSync(result.copyPath, 'utf8'), '笔记正文\n');
    assert.deepEqual(requests.slice(2), [detail, media]);
    await click(262);
    await until(async () => (await anchors()).length === 1, '无图标笔记核实后锚定');
    const [checked] = await anchors();
    assert.equal(checked.url, unmarked);
    assert.equal(checked.title, '实习找继任');
    assert.deepEqual(requests.slice(4), [unmarked]);
    await click(262);
    await until(async () => !(await anchors()).length, '取消已核实笔记');
    await click(492);
    await until(() => requests.includes(photo), '点击才检查图文笔记');
    await until(async () => !(await hasButton(492)), '确认图文后不再显示锚定按钮');
    assert.equal((await anchors()).length, 0);
    assert.deepEqual(requests.slice(4), [unmarked, photo]);
    const resultsPage = contents.getURL();
    await contents.executeJavaScript(`
      document.querySelector('.results').innerHTML = '<section class="note-item"><img><div class="title">新窗口笔记</div></section>' +
        '<section class="note-card"><img><div class="title">原页播放</div></section>';
      const cards = document.querySelectorAll('.results section');
      cards[0].onclick = () => { document.title = '打开新窗口'; window.open('${unmarked}', '_blank'); };
      cards[1].onclick = () => {
        history.pushState(null, '', '/search_result/opened?source=click');
        document.body.insertAdjacentHTML('beforeend', '<main class="note-container" style="position:fixed;inset:0"><video width="400" height="300" preload="none" src="${media}"></video><p id="detail-desc">原页正文</p></main>');
      };
      true;
    `);
    await anchors();
    await click(32);
    await until(() => contents.getTitle() === '打开新窗口', '新卡片收到点击');
    await until(async () => (await anchors()).length === 1, '新窗口笔记自动核实');
    assert.equal((await anchors())[0].url, unmarked);
    assert.equal(contents.getURL(), resultsPage);
    await click(32);
    await until(async () => !(await anchors()).length, '取消无链接的笔记');
    await click(262);
    await until(async () => (await anchors()).length === 1, '同页打开播放器后自动锚定');
    const [opened] = await anchors();
    assert.equal(opened.url, `${origin}/search_result/opened?source=click`);
    const [saved] = await evaluate(`window.sydney.collectVideoSelection(['${opened.id}'])`);
    assert.equal(saved.status, 'collected', saved.error);
    assert.equal(fs.readFileSync(saved.copyPath, 'utf8'), '原页正文\n');
    assert.deepEqual(fs.readFileSync(saved.videoPath), fs.readFileSync(sample));
    assert.deepEqual(requests.slice(6), [unmarked, media]);
  } finally {
    platform.protocol.unhandle('https');
  }
}

app.whenReady().then(verify).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
