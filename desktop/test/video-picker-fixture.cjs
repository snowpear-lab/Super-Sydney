const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');

async function verify() {
  const window = new BrowserWindow({
    show: false, width: 960, height: 700,
    webPreferences: {
      preload: path.join(app.getPath('userData'), 'picker.cjs'),
      offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false
    }
  });
  const contents = window.webContents;
  const selections = [];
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
    <article data-e2e="search-card-item"><img><div data-e2e="video-desc">剪辑指南</div></article>
    <li><img><span>03:31</span><div>第三条作品</div><a href="/video/7461234567890123458"></a></li>
  `, { headers: { 'content-type': 'text/html' } }));
  await window.loadURL('https://www.douyin.com/search/AI?type=video');
  const render = async (code = '') => {
    await contents.executeJavaScript(`${code}
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);
  };
  const click = async left => {
    const count = selections.length;
    for (const type of ['mouseDown', 'mouseUp']) {
      contents.sendInputEvent({ type, x: left + 26, y: 22, button: 'left', clickCount: 1 });
    }
    await render();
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
  assert.equal(await click(440), undefined);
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
  window.destroy();
}

app.whenReady().then(verify).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
