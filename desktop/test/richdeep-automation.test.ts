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

test('操作目标变化后重新读取页面并把错误反馈给模型', async () => {
  const { page, ctx, view } = setup();
  page.actionError = new Error('目标元素已变化，请重试');
  const inputs: Array<{ recovery: string[] }> = [];
  const request: typeof requestChatContent = async (_config, _system, input) => {
    inputs.push(JSON.parse(input) as { recovery: string[] });
    if (inputs.length === 2) page.actionError = null;
    return JSON.stringify({ action: 'click', id: inputs.length - 1, message: '打开目标页面' });
  };
  const automation = new RichdeepAutomation(ctx, view, fetch, request);
  assert.deepEqual(await automation.step('打开报表', []), { done: false, message: '已重新检查并调整操作：打开目标页面' });
  assert.match(inputs[1].recovery[0], /目标元素已变化/);
  assert.equal(page.snapshots, 2);
  assert.equal(page.actions, 2);
});

test('重复操作失败达到上限后停止并说明原因', async () => {
  const { page, ctx, view } = setup();
  page.actionError = new Error('目标元素已变化，请重试');
  const request: typeof requestChatContent = async () => JSON.stringify({ action: 'click', id: 0 });
  const result = await new RichdeepAutomation(ctx, view, fetch, request).step('打开报表', []);
  assert.equal(result.done, true);
  assert.match(result.message, /自动调整多次后仍未完成/);
  assert.equal(page.actions, 4);
});

test('敏感操作拦截后不会尝试绕过', async () => {
  const { page, ctx, view } = setup();
  page.actionError = new Error('请在页面中手动确认发送、发布或付款');
  const request: typeof requestChatContent = async () => JSON.stringify({ action: 'click', id: 0 });
  await assert.rejects(() => new RichdeepAutomation(ctx, view, fetch, request).step('确认付款', []), /手动确认/);
  assert.equal(page.actions, 1);
});

test('模型回复格式错误后可以重新生成', async () => {
  const { page, ctx, view } = setup();
  let calls = 0;
  const request: typeof requestChatContent = async (_config, _system, input) => {
    calls += 1;
    if (calls === 1) return '无法解析';
    assert.match((JSON.parse(input) as { recovery: string[] }).recovery[0], /JSON/);
    return JSON.stringify({ action: 'click', id: 0 });
  };
  const result = await new RichdeepAutomation(ctx, view, fetch, request).step('打开报表', []);
  assert.equal(result.done, false);
  assert.equal(page.actions, 1);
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

test('模型判断完成期间出现新弹窗时先重新观察', async () => {
  const { ctx } = setup();
  const rect = () => ({ width: 80, height: 30, top: 20, bottom: 50, left: 20, right: 100 });
  const button = { tagName: 'BUTTON', innerText: '关闭提示', disabled: false, getBoundingClientRect: rect, getAttribute: () => null, closest: () => null };
  const dialog = { innerText: '操作提示 关闭提示', getBoundingClientRect: rect, querySelectorAll: () => [button] };
  let dialogOpen = false;
  const document = {
    body: { innerText: '原页面' },
    querySelectorAll: (selector: string) => selector.includes('dialog[open]') && dialogOpen ? [dialog] : []
  };
  const sandbox = { document, window: {}, innerHeight: 800, innerWidth: 1000, location: { href: 'https://example.com' }, getComputedStyle: () => ({ display: 'block', visibility: 'visible' }) };
  const page = {
    isLoadingMainFrame: () => false,
    getURL: () => 'https://example.com',
    executeJavaScript: async (script: string) => runInNewContext(script, sandbox)
  };
  const seen: Array<{ page: { dialog: boolean; text: string }; recovery: string[] }> = [];
  const request: typeof requestChatContent = async (_config, _system, input) => {
    seen.push(JSON.parse(input) as typeof seen[number]);
    if (seen.length === 1) {
      dialogOpen = true;
      return JSON.stringify({ action: 'done', message: '已完成' });
    }
    return JSON.stringify({ action: 'stop', message: '请检查提示' });
  };
  const automation = new RichdeepAutomation(ctx, { automationContents: () => page } as never, fetch, request);
  assert.deepEqual(await automation.step('完成操作', []), { done: true, message: '请检查提示' });
  assert.equal(seen.length, 2);
  assert.equal(seen[1].page.dialog, true);
  assert.equal(seen[1].page.text, '操作提示 关闭提示');
  assert.match(seen[1].recovery[0], /弹窗发生变化/);
});
