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

test('应用模块优先操作当前可见的嵌入网页，否则操作模块界面', () => {
  for (const view of ['wewrite', 'xiaohongshu', 'video', 'ops']) {
    assert.equal(resolveAssistantTarget(view, false), `app:${view}`);
  }
  assert.equal(resolveAssistantTarget('wewrite', false, 'wechatMp'), 'wechatMp');
  assert.equal(resolveAssistantTarget('xiaohongshu', false, 'xhs'), 'xhs');
  assert.equal(resolveAssistantTarget('video', false, 'video-publish'), 'video-publish');
  assert.equal(resolveAssistantTarget('video', false, 'video-collect'), 'video-collect');
});
