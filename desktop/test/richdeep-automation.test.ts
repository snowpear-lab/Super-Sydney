import test from 'node:test';
import assert from 'node:assert/strict';
import type { AppContext } from '../app-context.ts';
import type { EmbeddedView } from '../services/embedded-view.ts';
import { RichdeepAutomation } from '../services/richdeep-automation.ts';
import type { requestChatContent } from '../services/llm-json.ts';
import { runInNewContext } from 'node:vm';

function setup() {
  const page = {
    url: 'https://report.richdeep.cn/first',
    token: 'first',
    loading: false,
    snapshots: 0,
    actions: 0,
    actionError: null as Error | null,
    isLoadingMainFrame() { return this.loading; },
    getURL() { return this.url; },
    async executeJavaScript(script: string) {
      if (script.includes('window.__sydneyAutomationSignatures = elements.map')) {
        this.snapshots += 1;
        return { url: this.url, token: this.token };
      }
      if (script.startsWith('window.__sydneyAutomationSnapshot')) return script.includes(JSON.stringify(this.token));
      this.actions += 1;
      if (this.actionError) throw this.actionError;
      return '按钮';
    }
  };
  const ctx = {
    settings: { read: () => ({ llmEnabled: true }) },
    llmConfig: () => ({ apiKey: 'key', baseUrl: 'https://example.com', model: 'test' })
  } as unknown as AppContext;
  const view = { automationContents: () => page } as unknown as EmbeddedView;
  return { page, ctx, view };
}

test('模型处理期间切换页面时重新读取新页面，不执行旧页面操作', async () => {
  const { page, ctx, view } = setup();
  const seen: string[] = [];
  const request: typeof requestChatContent = async (_config, _system, input) => {
    seen.push((JSON.parse(input) as { page: { url: string } }).page.url);
    if (seen.length === 1) {
      page.url = 'https://report.richdeep.cn/second';
      page.token = 'second';
      return JSON.stringify({ action: 'click', id: 0 });
    }
    return JSON.stringify({ action: 'click', id: 1, message: '已打开报表' });
  };
  const automation = new RichdeepAutomation(ctx, view, fetch, request);
  assert.deepEqual(await automation.step('打开报表', []), { done: false, message: '已打开报表' });
  assert.deepEqual(seen, ['https://report.richdeep.cn/first', 'https://report.richdeep.cn/second']);
  assert.equal(page.actions, 1);
});

test('同一地址重新加载时丢弃旧页面的操作', async () => {
  const { page, ctx, view } = setup();
  let requests = 0;
  const request: typeof requestChatContent = async () => {
    requests += 1;
    if (requests === 1) page.token = 'reloaded';
    return JSON.stringify({ action: 'click', id: 0 });
  };
  const automation = new RichdeepAutomation(ctx, view, fetch, request);
  await automation.step('打开报表', []);
  assert.equal(requests, 2);
  assert.equal(page.actions, 1);
});

test('点击引起页面切换时继续任务', async () => {
  const { page, ctx, view } = setup();
  page.actionError = new Error('Execution context was destroyed');
  const request: typeof requestChatContent = async () => JSON.stringify({ action: 'click', id: 0 });
  const automation = new RichdeepAutomation(ctx, view, fetch, request);
  assert.deepEqual(await automation.step('打开报表', []), { done: false, message: '页面正在切换，将继续检查新页面' });
});

test('等待页面加载时可以停止任务', async () => {
  const { page, ctx, view } = setup();
  page.loading = true;
  const request: typeof requestChatContent = async () => { throw new Error('不应调用模型'); };
  const automation = new RichdeepAutomation(ctx, view, fetch, request);
  const pending = automation.step('打开报表', []);
  automation.stop();
  assert.deepEqual(await pending, { done: true, message: '已停止自动化' });
  assert.equal(page.snapshots, 0);
});

test('页面加载完成后继续执行当前任务', async () => {
  const { page, ctx, view } = setup();
  page.loading = true;
  const request: typeof requestChatContent = async () => JSON.stringify({ action: 'done', message: '已完成' });
  const automation = new RichdeepAutomation(ctx, view, fetch, request);
  const pending = automation.step('查看报表', []);
  page.url = 'https://report.richdeep.cn/report';
  page.loading = false;
  assert.deepEqual(await pending, { done: true, message: '已完成' });
  assert.equal(page.snapshots, 1);
});

test('弹窗打开时只向模型提供弹窗内的可操作控件', async () => {
  const { ctx } = setup();
  const button = {
    tagName: 'BUTTON', innerText: '保存', disabled: false,
    getBoundingClientRect: () => ({ width: 80, height: 30, top: 20, bottom: 50, left: 20, right: 100 }),
    getAttribute: () => null,
    closest: () => null
  };
  const dialog = {
    innerText: '编辑弹窗 保存',
    getBoundingClientRect: button.getBoundingClientRect,
    querySelectorAll: () => [button]
  };
  const document = {
    body: { innerText: '后台页面信息' },
    querySelectorAll: (selector: string) => selector.startsWith('[role=dialog]') ? [dialog] : []
  };
  const window: Record<string, unknown> = {};
  const sandbox = { document, window, innerHeight: 800, innerWidth: 1000, location: { href: 'https://example.com' }, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) };
  const seen: Array<{ text: string; elements: Array<{ label: string }> }> = [];
  const page = {
    isLoadingMainFrame: () => false,
    getURL: () => 'https://example.com',
    executeJavaScript: async (script: string) => runInNewContext(script, sandbox)
  };
  const request: typeof requestChatContent = async (_config, _system, input) => {
    seen.push((JSON.parse(input) as { page: { text: string; elements: Array<{ label: string }> } }).page);
    return JSON.stringify({ action: 'done', message: '完成' });
  };
  const automation = new RichdeepAutomation(ctx, { automationContents: () => page } as never, fetch, request);
  await automation.step('保存', []);
  assert.equal(seen[0]?.text, '编辑弹窗 保存');
  assert.equal(seen[0]?.elements[0].label, '保存');
});
