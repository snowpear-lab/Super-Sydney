const { app, BrowserWindow, ipcMain, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');

app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
app.commandLine.appendSwitch('no-proxy-server');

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
  contents.send('video-picker:state', { ...state, platform: 'douyin', hosts: ['douyin.com'] });
  await render(`document.body.innerHTML = '<div class="search-result-list"><div class="result-entry"><a href="/video/7461234567890123477"><img><h3>鏂扮増鎼滅储鍗＄墖</h3><span>@鏂颁綔鑰?/span><span>01:18</span></a></div></div>';`);
  assert.equal((await click(0))?.url, 'https://www.douyin.com/video/7461234567890123477');
  contents.session.protocol.unhandle('https');
  await verifyDownload(directory);
  window.destroy();
}

function splitPlayer(picture, sound) {
  return `<video width="500" height="320" autoplay muted></video>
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
    </script>`;
}

function verifySplitFile(file) {
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries',
    'stream=codec_type,width,height:format=duration', '-of', 'json', file], { encoding: 'utf8' }));
  assert.deepEqual(probe.streams.map(stream => stream.codec_type), ['video', 'audio']);
  assert.equal(probe.streams[0].width, 160);
  assert.ok(Math.abs(Number(probe.format.duration) - 2) < 0.1);
  assert.ok(!fs.readdirSync(path.dirname(file)).some(name => name.includes('.part')));
}

async function verifyDownload(directory) {
  const timeout = setTimeout(() => {
    console.error('采集窗口测试超时', inspected, requested, view.state());
    app.exit(1);
  }, 48000);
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
  const sessionOnly = 'https://cdn.example.org/session.mp4';
  const requested = [];
  const detached = [];
  const webMedia = [];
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
  process.env.WEWRITE_HOME = directory;
  process.env.SYDNEY_LLM_BASE_URL = 'https://model.invalid/v1';
  ipcMain.handle('video:list', () => []);
  const model = { llmEnabled: false, calls: 0 };
  const ctx = { dataDir: directory, window: () => window, lastPages: { get: () => search, set() {}, forget() {} },
    settings: { read: () => model }, llmApiKey: () => 'fixture' };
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
        ${splitPlayer(picture, sound)}<h1>分轨作品</h1>
      </main>` : request.url === search ? `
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
    if (request.url.startsWith('https://cdn.example.org/')) {
      webMedia.push(request.url);
      if (request.url === sessionOnly) return new Response(null, { status: 403 });
      return new Response(fs.readFileSync(sample), { headers: { 'content-type': 'video/mp4' } });
    }
    if (request.url === 'https://model.invalid/v1/chat/completions') {
      model.calls++;
      const topics = [{ title: '海边逆光怎么拍出层次？', angle: '在同一机位比较两种曝光。', hook: '别急着按快门。', sources: [1, 2] }];
      return Response.json({ choices: [{ message: { content: JSON.stringify({ topics }) } }] });
    }
    detached.push(request.url);
    return new Response(null, { status: 403 });
  });
  const evaluate = code => window.webContents.executeJavaScript(code);
  const button = label => `Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '${label}')`;
  const activate = async label => {
    await until(() => evaluate(`!!${button(label)} && !${button(label)}.disabled`), label);
    await evaluate(`${button(label)}.click()`);
  };
  const pane = label => `Array.from(document.querySelectorAll('.collector-pane option')).some(option => option.textContent === '${label}')`;
  const returnToWeb = async () => {
    await until(() => evaluate(`${pane('平台网页')} && !document.querySelector('.collector-pane').disabled`), '平台网页');
    await evaluate(`(() => {
      const select = document.querySelector('.collector-pane');
      select.value = 'web';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  };
  try {
    window.setIgnoreMouseEvents(true);
    window.showInactive();
    await window.loadURL('data:text/html,<!doctype html><body class="workspace"></body>');
    await window.webContents.insertCSS(fs.readFileSync(path.join(__dirname, '../styles.css'), 'utf8').trimStart());
    await evaluate(fs.readFileSync(path.join(directory, 'renderer/index.js'), 'utf8'));
    await activate('数据采集');
    await activate('选择视频');
    await until(() => window.contentView.children.length && !view.state().loading && view.state().url === search, '加载采集网页');
    const viewport = window.contentView.children[0];
    const height = viewport.getBounds().height;
    assert.ok(height >= window.getContentSize()[1] - 160, `网页可用高度 ${height}`);
    await activate('全部平台');
    await until(() => viewport.getBounds().height < height, '展开搜索范围时网页让出空间');
    await evaluate(`document.querySelector('.collector-scope input').click()`);
    await until(() => evaluate(`!!${button('搜索 3 个平台')}`), '多选搜索范围');
    await activate('全选');
    await activate('全部平台');
    await until(() => viewport.getBounds().height === height, '收起搜索范围后恢复网页高度');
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
      await returnToWeb();
      await clickAnchor(270);
      await activate('下载视频和文案');
      await until(() => evaluate(pane('采集记录 2')), '从当前作品弹窗直接采集');
      const [modalItem] = await evaluate('window.sydney.listVideoCollection()');
      assert.equal(modalItem.url, 'https://www.douyin.com/video/7461234567890123481');
      assert.equal(modalItem.status, 'collected', modalItem.error);
      assert.equal(fs.readFileSync(modalItem.copyPath, 'utf8'), '弹窗文案\n');
      assert.deepEqual(inspected, [search, source]);
      await returnToWeb();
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
      await until(() => evaluate(`${pane('待确认 0')} && !${button('重试此条')}`), '刷新详情后直接下载并移除待确认锚点');
      assert.deepEqual(inspected, [search, source, retryPage]);
      assert.deepEqual(requested, [media, media, restricted, refreshed]);
      assert.deepEqual(detached, []);
      assert.equal((await evaluate('window.sydney.listVideoCollection()')).length, 3);
      const [retried] = await evaluate('window.sydney.listVideoCollection()');
      assert.equal(retried.id, failed.id);
      assert.equal(retried.status, 'collected', retried.error);
      assert.equal(retried.copyPath, failed.copyPath);
      assert.deepEqual(fs.readFileSync(retried.videoPath), fs.readFileSync(sample));
      await returnToWeb();
      await until(() => view.state().visible, '返回选片页');
      await contents.executeJavaScript(`document.querySelector('[role="dialog"]').remove(); history.replaceState({}, '', '/search/edit');`);
      await clickAnchor(750);
      await activate('下载视频和文案');
      await until(() => evaluate(pane('采集记录 4')), '下载动态播放器的画面和声音', 12000);
      const [split] = await evaluate('window.sydney.listVideoCollection()');
      assert.equal(split.url, splitPage);
      assert.equal(split.status, 'collected', `${split.error} ${JSON.stringify(requested)}`);
      assert.deepEqual(requested.slice(4), [sound, picture, sound, picture]);
      assert.deepEqual(detached, []);
      verifySplitFile(split.videoPath);
      const { remuxCollectedVideo } = require(path.join(directory, 'main/video-render.cjs'));
      const input = path.join(directory, 'picture.mp4');
      const rejected = path.join(directory, 'wrong.mp4');
      const expected = { width: 160, height: 120, seconds: 2 };
      const complete = path.join(directory, 'complete.mp4');
      const preserved = path.join(directory, 'preserved.mp4');
      execFileSync('ffmpeg', ['-v', 'error', '-i', split.videoPath, '-c', 'copy', '-metadata', 'title=原片', complete], { windowsHide: true });
      await remuxCollectedVideo(complete, 'mov', preserved, expected);
      assert.deepEqual(fs.readFileSync(preserved), fs.readFileSync(complete));
      await assert.rejects(remuxCollectedVideo(input, 'mov', rejected, expected), /未完整读取画面和声音/);
      await assert.rejects(remuxCollectedVideo(input, 'mov', rejected, { ...expected, second: input }), /同一作品/);
      await assert.rejects(remuxCollectedVideo(input, 'mov', rejected, { ...expected, seconds: 30 }), /时长或分辨率/);
      assert.equal(fs.existsSync(rejected), false);
      await returnToWeb();
      await until(() => view.state().visible, '返回采集网页');
      await verifyXhs(registry, view, window, evaluate, sample);
      await verifyX(registry, view, window, evaluate, sample);
      assert.deepEqual(detached, []);
    }
    platform.protocol.unhandle('https');
    await verifySearch(registry, view, window, evaluate, activate, sample, model, webMedia);
    assert.deepEqual(detached, []);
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
    if (platform.protocol.isProtocolHandled('https')) platform.protocol.unhandle('https');
    session.defaultSession.protocol.unhandle('https');
  }
}

async function verifyCustomPage(registry, view, window, evaluate, activate, webMedia, sample) {
  const home = 'https://library.example.org/gallery';
  await activate('全部平台');
  await activate('添加 / 管理平台');
  await until(() => evaluate("!!document.querySelector('.video-platform-form')"), '打开添加平台窗口');
  await evaluate(`(() => {
    const fields = document.querySelectorAll('.video-platform-form input');
    ['视频书架', '${home}'].forEach((value, index) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(fields[index], value);
      fields[index].dispatchEvent(new Event('input', { bubbles:true }));
    });
  })()`);
  await activate('添加平台');
  await until(() => registry.list().some(config => config.home === home), '添加通用网页');
  const config = registry.list().find(config => config.home === home);
  const partition = session.fromPartition(config.partition);
  const sessionOnly = 'https://cdn.example.org/session.mp4';
  const confirmations = [];
  const pageMedia = [];
  const original = view.confirmMediaHost;
  view.confirmMediaHost = async (platform, host) => { confirmations.push([platform,host]); return true; };
  partition.protocol.handle('https', request => {
    if (request.url === sessionOnly) {
      pageMedia.push(request.url);
      return new Response(fs.readFileSync(sample), {
        headers: { 'access-control-allow-origin': home, 'content-type': 'video/mp4' }
      });
    }
    if (request.url !== home) return new Response(null, { status: 404 });
    return new Response(`<!doctype html><meta charset="utf-8"><title>视频书架</title>
      <style>body {margin:0;display:flex;flex-wrap:wrap} article {width:310px} video{display:block;background:#22334a}
        a {display:block;width:180px;height:180px} img{width:180px;height:130px}</style>
      <article id="first"><video width="300" height="180" preload="none" src="https://cdn.example.org/one.mp4?temp=first"></video>
        <h2>第一条</h2><p>第一个视频的介绍</p></article>
      <article><video width="105" height="65" preload="none" src="${sessionOnly}"></video>
        <h2>第二条</h2><p>第二个视频的介绍</p></article>
      <article><a href="/episodes/3"><img alt="第三条"><span class="duration">01:30</span></a></article>
      <article><a href="/news"><img alt="普通文章"></a></article>
      <article><a href="/video/4" title="第四条"><video preload="none" poster="/cover.jpg"></video></a></article>
      <article><video preload="none" src="/preview.mp4" data-src="/5.mp4"></video></article>
      <article><video preload="none" src="/preview.mp4" data-src="/6.mp4"></video></article>`, { headers: { 'content-type': 'text/html' } });
  });
  try {
    await until(() => evaluate(`!!document.querySelector('.publisher-toolbar option[value="${config.id}"]')`), '自定义平台已加入列表');
    await evaluate(`(() => {
      const select = document.querySelector('.collector-panel .publisher-toolbar select');
      select.value = '${config.id}';
      select.dispatchEvent(new Event('change', {bubbles:true}));
    })()`);
    await until(() => view.state().url === home && !view.state().loading && view.state().visible, '加载自定义网页');
    if (await evaluate("Array.from(document.querySelectorAll('.collector-panel button')).some(b => b.textContent === '选择视频')")) {
      await activate('选择视频');
    }
    const contents = window.contentView.children[0].webContents;
    const page = code => contents.executeJavaScript(code);
    const cards = await contents.executeJavaScriptInIsolatedWorld(1024, [{
      code: `window.readVideoSearchPage(${JSON.stringify({ platform: config.id, hosts: config.hosts, custom: true })}).cards`
    }]);
    assert.deepEqual(cards.map(card => card.url), [home, 'https://library.example.org/episodes/3', 'https://library.example.org/video/4']);
    contents.debugger.attach();
    const click = async (x, y) => {
      await page('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
      for (const type of ['mousePressed', 'mouseReleased']) {
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
      }
    };
    await until(() => page('document.elementFromPoint(32,22)?.parentElement === document.documentElement'), '通用锚定按钮');
    await click(32, 22);
    await until(() => evaluate("document.body.innerText.includes('核对已选 1')"), '通用自动选片');
    await click(40, (await page('document.documentElement.clientHeight')) - 24);
    const [left, top] = await page("(() => { const r=document.querySelectorAll('video')[1].getBoundingClientRect();return [r.x+30,r.y+30] })()");
    await click(left, top);
    await until(() => evaluate("document.body.innerText.includes('核对已选 2')"), '手动选中第二个播放器');
    await until(() => page(`document.elementFromPoint(${left},${top})?.parentElement === document.documentElement`), '手动选择后显示已锚定');
    assert.deepEqual(webMedia, []);
    await page("document.body.append(document.querySelector('#first'))");
    await activate('下载视频和文案');
    await until(() => evaluate("document.querySelector('.collector-list')?.innerText.includes('第一个视频的介绍')"), '批量保存通用网页');
    const items = (await evaluate('window.sydney.listVideoCollection()')).filter(item => item.platform === config.id);
    assert.deepEqual(items.map(item => item.title), ['第二条', '第一条']);
    assert.notEqual(items[0].id, items[1].id);
    assert.ok(items.every(item => item.status === 'collected' && fs.existsSync(item.videoPath)));
    assert.equal(fs.readFileSync(items[0].copyPath, 'utf8'), '第二个视频的介绍\n');
    assert.ok(!JSON.stringify(items).includes('temp='));
    assert.deepEqual(webMedia, ['https://cdn.example.org/one.mp4?temp=first', sessionOnly]);
    assert.deepEqual(pageMedia, [sessionOnly]);
    assert.deepEqual(confirmations, [[config.id, 'cdn.example.org']]);
    assert.ok(!registry.get(config.id).hosts.includes('cdn.example.org'));
    assert.deepEqual(registry.get(config.id).mediaHosts, ['cdn.example.org']);
    await activate('全部平台');
    await activate('添加 / 管理平台');
    await until(() => evaluate("!!document.querySelector('.video-platform-form select')"), '编辑平台');
    await evaluate(`(() => {
      const select = document.querySelector('.video-platform-form select');
      select.value = '${config.id}';
      select.dispatchEvent(new Event('change', { bubbles:true }));
    })()`);
    const revoke = 'document.querySelector(\'[aria-label="移除媒体域名 cdn.example.org"]\')';
    await until(() => evaluate('!!' + revoke), '显示已授权媒体域名');
    await evaluate(revoke + '.scrollIntoView({block:"center"})');
    await evaluate(revoke + '.click()');
    await activate('保存修改');
    await until(() => !registry.get(config.id).mediaHosts.length, '撤销媒体域名');
  } finally {
    view.confirmMediaHost = original;
    partition.protocol.unhandle('https');
  }
}

async function verifySearch(registry, view, window, evaluate, activate, sample, model, webMedia) {
  const pages = {
    douyin: `<div role="dialog" hidden><video></video></div>
      <article data-e2e="search-card-item" data-aweme-id="7461234567890123490">
      <h3>夏日海边取景技巧</h3><div class="author">海风</div>
      <span class="metrics">点赞 1.2万 评论 128 收藏 500</span></article>
      <article data-video-id="7461234567890123491"><h3>海边漫步</h3><span>点赞 0</span><span hidden>评论 600</span></article>`,
    bilibili: `<article class="bili-video-card"><a href="/video/BV123"><h3>海边拍摄指南</h3></a>
      <div class="bili-video-card__info--author">山海</div><div class="bili-video-card__stats--left">
      <span class="bili-video-card__stats--item">23.5万</span><span class="bili-video-card__stats--item">998</span></div>
      <span aria-label="收藏">8,900</span></article>`,
    xiaohongshu: `<section class="note-item"><a class="cover" href="/search_result/sea"><img><span class="duration">01:25</span></a>
      <div class="title">日落时分的海边</div><div class="like-wrapper">1.5k</div><button>51 条评论</button></section>
      <section class="note-item"><a class="cover" href="/explore/photo"><img><svg class="duration" width="16" height="16"></svg>
        <time datetime="2026-12-18T12:30">12:30</time></a><div class="title">图文笔记</div></section>`,
    shipinhao: '<div class="login-modal">扫码登录</div>'
  };
  const visits = [];
  const picture = 'https://video.bilivideo.com/123-1-30032.m4s';
  const sound = 'https://audio.bilivideo.cn/123-1-30280.m4s';
  const tracks = [];
  const partitions = registry.list().map(config => {
    view.resetPlatform(config.id);
    const partition = session.fromPartition(config.partition);
    partition.protocol.handle('https', request => {
      const url = new URL(request.url);
      const html = body => new Response(`<!doctype html><meta charset="utf-8">${body}`, { headers: { 'content-type': 'text/html' } });
      if (config.id === 'bilibili' && [sound, picture].includes(request.url)) {
        tracks.push(request.url);
        const headers = { 'access-control-allow-origin': 'https://www.bilibili.com', 'content-type': 'application/octet-stream' };
        if (request.referrer !== config.home || tracks.length === 3) return new Response(null, { status: 403, headers });
        const file = path.join(path.dirname(sample), request.url === sound ? 'sound.mp4' : 'picture.mp4');
        return new Response(fs.readFileSync(file), { headers });
      }
      if (url.pathname === '/sample.mp4') return new Response(fs.readFileSync(sample), { headers: { 'content-type': 'video/mp4' } });
      if (request.url !== config.home) {
        visits.push(url.pathname);
        if (url.pathname === '/video/BV123') return html(`<meta property="og:video" content="https://player.bilibili.com/player.html">
          <main id="bilibili-player">${splitPlayer(picture, sound)}</main><div id="v_desc"><span class="desc-info-text">分轨简介</span></div>`);
        return html(`<main><video width="400" height="230" preload="none" src="/sample.mp4"></video><div class="video-desc">海边文案</div><p id="detail-desc">海边文案</p></main>`);
      }
      if (config.id === 'shipinhao') return html(pages.shipinhao);
      return html(`<form><input type="search"><button>搜索</button></form>
        <article><a href="/video/123"><h3>旧的推荐</h3></a></article><main></main>
        <script>document.forms[0].onsubmit = event => {
          event.preventDefault();
          if (document.querySelector('input').value !== '海边') return;
          history.pushState({}, '', '/search/海边${config.id === 'douyin' ? '?modal_id=123' : ''}');
          setTimeout(() => {
            const main = document.querySelector('main');
            const root = ${config.id === 'xiaohongshu'} ? main.attachShadow({mode:'open'}) : main;
            root.innerHTML = ${JSON.stringify(pages[config.id])};
            if (${config.id === 'douyin'}) {
              let next = 100;
              setInterval(() => root.querySelector('[data-video-id]').dataset.videoId = String(++next), 200);
            }
          }, 850);
        };</script>`);
    });
    return partition;
  });
  const input = (selector, value) => evaluate(`(() => {
    const field = document.querySelector('${selector}');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '${value}');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const table = () => evaluate(`Array.from(document.querySelectorAll('.collector-table tbody tr'), row => row.innerText)`);
  try {
    await input('input[type=search]', '海边');
    await activate('搜索 4 个平台');
    await until(async () => (await table()).length === 4, '自动汇总视频卡片', 10000);
    assert.equal(window.contentView.children.length, 0);
    assert.match(await evaluate('document.body.innerText'), /请先在平台网页中登录/);
    const rows = await table();
    assert.match(rows[0], /海边拍摄指南[\s\S]*235,000[\s\S]*8,900/);
    const biliId = await evaluate(`document.querySelector('.collector-table tbody input').id.slice('result-'.length)`);
    assert.doesNotMatch(rows[0], /998/);
    assert.match(rows[1], /夏日海边取景技巧[\s\S]*12,628[\s\S]*12,000/);
    assert.match(rows[2], /日落时分的海边[\s\S]*1,551/);
    assert.doesNotMatch(rows[3], /600/);
    assert.deepEqual(visits, []);
    const balanced = `document.querySelector('.collector-filters input[type="checkbox"]')`;
    assert.equal(await evaluate(balanced + '.checked'), true);
    await evaluate(balanced + '.click()');
    assert.match(await evaluate(`document.querySelector('.collector-filters').innerText`), /显示前/);
    await evaluate(balanced + '.click()');
    assert.deepEqual(await table(), rows);
    const topics = () => evaluate(`document.querySelector('.collector-topics')?.innerText`);
    assert.match(await topics(), /热点选题[\s\S]*2 条相关作品/);
    assert.equal(await evaluate(`document.querySelectorAll('.collector-topics li').length`), 3);
    assert.equal(model.calls, 0);
    await evaluate(`document.querySelector('.collector-topics summary').click()`);
    assert.match(await topics(), /海边拍摄指南 · 播放 235,000/);
    assert.match(await topics(), /夏日海边取景技巧 · 互动 12,628/);
    await evaluate(`document.querySelector('.collector-topics summary').click()`);
    await activate('收起');
    assert.equal(await evaluate(`document.querySelectorAll('.collector-topics li').length`), 0);
    await activate('展开');
    await activate('AI 提炼选题');
    await until(async () => (await topics()).includes('允许调用内容模型'), '未开启内容模型时保留本地选题');
    assert.match(await topics(), /海边 · 拍摄/);
    assert.equal(model.calls, 0);
    model.llmEnabled = true;
    await activate('AI 提炼选题');
    await until(async () => (await topics()).includes('别急着按快门'), 'AI 提炼检索结果');
    assert.equal(model.calls, 1);
    await activate('用于视频');
    const seed = `document.querySelector('.video-create-grow input').value`;
    await until(() => evaluate(`${seed}.includes('别急着按快门')`), '选题带入视频制作');
    assert.match(await evaluate(seed), /海边逆光怎么拍出层次.*同一机位/);
    await input('.video-create-grow input', '已有选题');
    await activate('数据采集');
    assert.match(await topics(), /别急着按快门/);
    await evaluate(`window.confirm = () => { document.title = '取消替换'; return false; }; void 0`);
    await activate('用于视频');
    assert.equal(await evaluate('document.title'), '取消替换');
    assert.equal(await evaluate(seed), '已有选题');
    await activate('评论');
    await input('.collector-filters input[min="0"]', '51');
    assert.equal((await table()).length, 2);
    assert.doesNotMatch(await topics(), /别急着按快门/);
    assert.equal(model.calls, 1);
    await input('.collector-filters input[max]', '61');
    assert.match(await evaluate('document.body.innerText'), /1–60/);
    assert.equal(await topics(), undefined);
    await input('.collector-filters input[max]', '1');
    assert.equal((await table()).length, 1);
    await evaluate(`document.querySelector('.collector-table tbody input').click()`);
    await input('.collector-filters input[max]', '2');
    assert.equal(await evaluate(`document.querySelector('.collector-table thead input').indeterminate`), true);
    await evaluate(`document.querySelector('.collector-table thead input').click()`);
    assert.deepEqual(visits, []);
    if (fs.existsSync(sample)) {
      await activate('批量采集（2）');
      await until(() => evaluate(`document.querySelector('.collector-list')?.innerText.includes('海边文案')`), '批量保存视频和文案', 10000);
      assert.deepEqual(visits, ['/video/7461234567890123490', '/search_result/sea']);
      const saved = await evaluate('window.sydney.listVideoCollection()');
      assert.deepEqual(saved.slice(0, 2).map(item => item.status), ['collected', 'collected']);
      await activate('检查无水印版本');
      await until(() => evaluate(`document.title.includes('抽检未发现小红书水印')`), '重查已保存的小红书视频');
      const [checked] = await evaluate('window.sydney.listVideoCollection()');
      assert.equal(checked.videoPath, saved[0].videoPath);
      assert.deepEqual(fs.readFileSync(checked.videoPath), fs.readFileSync(sample));

      const beforeBili = visits.length;
      const [failed] = await evaluate(`window.sydney.collectVideoResults(['${biliId}'])`);
      assert.equal(failed.status, 'video-unavailable', failed.error);
      assert.match(failed.error, /HTTP 403/);
      assert.deepEqual(tracks, [sound, picture, sound]);
      assert.equal(failed.videoPath, '');
      assert.equal(fs.readFileSync(failed.copyPath, 'utf8'), '分轨简介\n');
      const [retried] = await evaluate(`window.sydney.retryVideoCollection('${biliId}')`);
      assert.equal(retried.status, 'collected', retried.error);
      assert.equal(retried.copyPath, failed.copyPath);
      assert.equal(retried.videoPath.replace(/\.mp4$/, '.txt'), failed.copyPath);
      assert.deepEqual(tracks.slice(3), [sound, picture, sound, picture]);
      assert.deepEqual(visits.slice(beforeBili), ['/video/BV123', '/video/BV123']);
      verifySplitFile(retried.videoPath);
    }
    await evaluate(`(() => {
      const select = document.querySelector('.collector-pane');
      select.value = 'results';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await until(() => window.contentView.children.length === 0, '返回搜索结果时摘除平台网页');
    assert.equal(await evaluate("document.querySelector('.collector-filters input[max]').value"), '2');
    assert.equal((await table()).length, 2);
    assert.equal(await evaluate("document.querySelector('.collector-filters input[min=\"0\"]').value"), '51');
    await input('.collector-filters input[min="0"]', '');
    await input('.collector-filters input[max]', '20');
    assert.equal((await table()).length, 4);
    await evaluate(`document.querySelector('.collector-table tbody .button').click()`);
    await until(() => view.state().visible && view.state().url.endsWith('/video/7461234567890123490'), '从搜索结果查看原作');
    await activate('返回搜索结果');
    await until(() => window.contentView.children.length === 0, '点击返回搜索结果后摘除平台网页');
    assert.equal((await table()).length, 4);
    await evaluate(`document.querySelector('.collector-table tbody tr:nth-child(2) input').click()`);
    await activate('小红书 · 1 条');
    await until(() => view.state().visible && view.state().platform === 'xiaohongshu', '打开小红书搜索页');
    const listing = window.contentView.children[0].webContents;
    await listing.executeJavaScript(`document.querySelector('main').shadowRoot.querySelector('.note-item').insertAdjacentHTML('afterend',
      '<div class="login-modal">扫码登录</div>')`);
    const blocked = await evaluate(`window.sydney.refreshVideoSearch('xiaohongshu', '海边')`);
    assert.match(blocked.error, /登录/);
    assert.deepEqual(blocked.rows, []);
    await listing.executeJavaScript(`document.querySelector('main').shadowRoot.querySelector('.login-modal').remove();
      history.replaceState({}, '', '/search_result?keyword=其他')`);
    const foreign = await evaluate(`window.sydney.refreshVideoSearch('xiaohongshu', '海边')`);
    assert.match(foreign.error, /本次关键词/);
    await listing.executeJavaScript(`history.replaceState({}, '', '/search_result?keyword=海边')`);
    await listing.executeJavaScript(`document.querySelector('main').shadowRoot.querySelector('.note-item').insertAdjacentHTML('afterend',
      '<section class="note-item"><a class="cover" href="/explore/late"><span class="playIcon"></span></a><div class="title">稍后加载的视频</div></section>')`);
    await activate('识别本页并返回');
    await until(async () => (await table()).length === 5, '补充当前页并保留其他平台，已读作品不重复');
    assert.match((await table()).join(' '), /稍后加载的视频/);
    assert.equal(await evaluate(`document.querySelector('.collector-table tbody tr:nth-child(2) input').checked`), true);
    await input('.collector-filters input[max]', '1');
    assert.match(await evaluate(`document.querySelector('.collector-filters').innerText`), /另有 1 条已勾选/);
    await evaluate(`document.querySelector('.collector-table thead input').click()`);
    await input('.collector-filters input[max]', '20');
    assert.equal(await evaluate(`document.querySelectorAll('.collector-table tbody input:checked').length`), 2);
    await evaluate(`document.querySelector('.collector-topics summary').click()`);
    await evaluate(`document.querySelector('.collector-topics details button').click()`);
    await until(() => view.state().visible && view.state().url.endsWith('/video/7461234567890123490'), '从选题打开对应的参考作品');
    if (fs.existsSync(sample)) await verifyCustomPage(registry, view, window, evaluate, activate, webMedia, sample);
  } finally {
    for (const partition of partitions) partition.protocol.unhandle('https');
  }
}

async function verifyX(registry, view, window, evaluate, sample) {
  const config = registry.save({ label: '自定义网页', home: 'https://x.com/home' });
  const partition = session.fromPartition(registry.get(config.id).partition);
  const media = 'https://video.twimg.com/ext_tw_video/52/pu/vid/640x360/clip.mp4';
  const base = 'https://video.twimg.com/ext_tw_video/53/pu/pl/';
  const master = `${base}main.m3u8?tag=1`;
  const other = master.replace('/53/', '/54/');
  const files = new Map([[master, '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="stereo",URI="sound.m3u8"\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=160x120,AUDIO="stereo"\npicture.m3u8']]);
  for (const track of ['picture', 'sound']) {
    const bytes = fs.readFileSync(path.join(path.dirname(sample), track + '.mp4'));
    const offset = bytes.indexOf('moof') - 4;
    assert.ok(offset > 0);
    files.set(`${base}${track}.m3u8`, `#EXTM3U\n#EXT-X-MAP:URI="${track}.init"\n#EXTINF:2,\n${track}.m4s\n#EXT-X-ENDLIST`);
    files.set(`${base}${track}.init`, bytes.subarray(0, offset));
    files.set(`${base}${track}.m4s`, bytes.subarray(offset));
  }
  const requests = [];
  partition.protocol.handle('https', request => {
    requests.push(request.url);
    if (request.url === media) return new Response(fs.readFileSync(sample), {
      headers: { 'content-type': 'video/mp4', 'access-control-allow-origin': 'https://x.com' }
    });
    if (files.has(request.url) || request.url === other) return new Response(files.get(request.url) || 'other', {
      headers: { 'access-control-allow-origin': 'https://x.com', 'content-type': request.url.includes('.m3u8') ?
        'application/vnd.apple.mpegurl' : 'application/octet-stream' }
    });
    if (request.url !== config.home) return new Response(null, { status: 404 });
    return new Response(`<!doctype html><meta charset="utf-8">
      <article data-testid="tweet">
        <div data-testid="videoPlayer"><video width="400" height="250" preload="none" src="${media}"></video></div>
        <a href="/writer">主页</a><a href="/writer/status/123?s=20"><time>今天</time></a>
        <div data-testid="User-Name">作者</div><div data-testid="tweetText">动态正文</div>
      </article>
      <article data-testid="tweet"><a href="/other/status/124"><time>昨天</time></a>
        <div role="link"><video width="400" height="200"></video></div></article>
      <article data-testid="tweet"><a href="/other/status/125"><time>今天</time></a>纯文字</article>
      <article data-testid="tweet"><a href="/other/status/126"><time>今天</time></a>
        <div data-testid="videoComponent"><video></video><video></video></div></article>
      <article data-testid="tweet"><div data-testid="tweetText"><a href="/other/status/127/video/1">其他视频</a></div>
        <video></video></article>`,
      { headers: { 'content-type': 'text/html' } });
  });
  try {
    view.show(config.id);
    await until(() => !view.state().loading && view.state().url === config.home, 'X 首页');
    const contents = window.contentView.children[0].webContents;
    const anchors = () => evaluate('window.sydney.setVideoPicker(true)');
    await anchors();
    const cards = await contents.executeJavaScriptInIsolatedWorld(1024, [{
      code: `window.readVideoSearchPage(${JSON.stringify({ platform: config.id, hosts: config.hosts })}).cards`
    }]);
    assert.deepEqual(cards.map(row => row.url), ['https://x.com/writer/status/123']);
    await until(() => contents.executeJavaScript('document.elementFromPoint(32,28)?.parentElement === document.documentElement'), 'X 锚定按钮');
    contents.debugger.attach();
    const click = async () => {
      await contents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
      await until(() => contents.executeJavaScript('document.elementFromPoint(32,28)?.parentElement === document.documentElement'), 'X 锚定按钮已刷新');
      for (const type of ['mousePressed', 'mouseReleased']) {
        await contents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x: 32, y: 28, button: 'left', clickCount: 1 });
      }
    };
    await click();
    await until(async () => (await anchors()).length === 1, '锚定 X 帖子');
    await click();
    await until(async () => !(await anchors()).length, '取消锚定 X 帖子');
    await click();
    await until(async () => (await anchors()).length === 1, '重新锚定 X 帖子');
    const [anchor] = await anchors();
    assert.equal(anchor.url, cards[0].url);
    assert.equal(anchor.author, '作者');
    assert.deepEqual(requests, [config.home]);
    const [item] = await evaluate(`window.sydney.collectVideoSelection(['${anchor.id}'])`);
    assert.equal(item.status, 'collected', item.error);
    assert.deepEqual(requests, [config.home, media]);
    assert.deepEqual(fs.readFileSync(item.videoPath), fs.readFileSync(sample));
    assert.equal(fs.readFileSync(item.copyPath, 'utf8'), '动态正文\n');
    await contents.executeJavaScript(`(async () => {
      document.querySelector('time').parentElement.href = '/writer/status/456';
      const video = document.querySelector('video');
      video.poster = 'https://pbs.twimg.com/ext_tw_video_thumb/53/pu/img/poster.jpg';
      video.src = URL.createObjectURL(new MediaSource());
      await (await fetch('${other}')).text();
      await (await fetch('${master}')).text();
    })()`);
    await until(() => contents.executeJavaScript("document.querySelector('video').currentSrc.startsWith('blob:')"), 'X 动态播放器');
    await click();
    await until(async () => (await anchors())[0]?.url.endsWith('/456'), 'X 复用卡片切换帖子');
    const [split] = await anchors();
    const [saved] = await evaluate(`window.sydney.collectVideoSelection(['${split.id}'])`);
    assert.equal(saved.status, 'collected', saved.error);
    verifySplitFile(saved.videoPath);
    assert.equal(requests.filter(url => url === other).length, 1, '不下载其他帖子的视频');
    assert.equal(requests.filter(url => url === master).length, 2);
    await contents.executeJavaScript(`document.querySelector('time').parentElement.href = '/writer/status/789';
      document.querySelector('video').setAttribute('controlslist','nodownload')`);
    await click();
    await until(async () => (await anchors())[0]?.url.endsWith('/789'), 'X 限制保存的帖子');
    const [limited] = await anchors();
    const before = requests.length;
    const [blocked] = await evaluate(`window.sydney.collectVideoSelection(['${limited.id}'])`);
    assert.equal(blocked.status, 'video-unavailable');
    assert.match(blocked.error, /限制保存/);
    assert.equal(requests.length, before);
    await evaluate(`window.sydney.removeVideoAnchors(['${limited.id}'])`);
  } finally {
    partition.protocol.unhandle('https');
    view.resetPlatform(config.id);
    registry.remove(config.id);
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
          root.querySelector('button').onclick = () => {
            const keyword = root.querySelector('input').value;
            history.pushState(null, '', '?keyword=' + encodeURIComponent(keyword));
            if (keyword === '再次搜索') {
              const note = document.querySelector('.note-item');
              note.replaceWith(note.cloneNode(true));
            }
          };
        </script>` : '';
    return new Response(`<!doctype html><meta charset="utf-8">${html}`, { headers: { 'content-type': 'text/html' } });
  });
  try {
    view.show(config.id);
    await until(() => !view.state().loading && view.state().url === config.home, '小红书首页');
    const search = keyword => evaluate(`window.sydney.searchVideoPlatforms(['xiaohongshu'], ${JSON.stringify(keyword)})`);
    const [fallback] = await search('夏天 & 海边');
    assert.equal(fallback.error, '');
    assert.deepEqual(fallback.rows.map(row => row.title), ['视频笔记']);
    assert.equal(new URL(view.state().url).searchParams.get('keyword'), '夏天 & 海边');
    const [submitted] = await search('视频');
    assert.equal(submitted.error, '');
    assert.deepEqual(submitted.rows, [], '仅地址变化时不将上一次的搜索结果当成新视频');
    assert.equal(new URL(view.state().url).searchParams.get('keyword'), '视频');
    const [rebuilt] = await search('再次搜索');
    assert.deepEqual(rebuilt.rows.map(row => row.title), ['视频笔记'], '新搜索重新渲染的同一作品可以再次入选');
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
