import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAssistantTarget } from '../services/assistant-target.ts';

test('悬浮助手区分应用页面与代充嵌入网页', () => {
  assert.equal(resolveAssistantTarget('site', true), 'site');
  assert.equal(resolveAssistantTarget('site', false), 'app:site');
  assert.equal(resolveAssistantTarget('settings', false), 'app:settings');
  assert.equal(resolveAssistantTarget('richdeep', false), 'richdeep');
  assert.equal(resolveAssistantTarget('site16688', false), 'site16688');
});

test('没有平台网页覆盖时可以操作各模块的应用界面', () => {
  for (const view of ['wewrite', 'xiaohongshu', 'video', 'ops']) {
    assert.equal(resolveAssistantTarget(view, false), `app:${view}`);
    assert.throws(() => resolveAssistantTarget(view, false, true), /独立的发布或数据操作流程/);
  }
});
