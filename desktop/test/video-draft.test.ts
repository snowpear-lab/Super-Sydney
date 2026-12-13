import test from 'node:test';
import assert from 'node:assert/strict';
import type { VideoPublishProgress } from '../shared.ts';
import {
  checkDraftIdentity,
  draftAction,
  draftBodyHash,
  draftEditorUrl,
  draftPlan,
  matchesDraft,
  trackDraftProgress
} from '../services/video-draft.ts';

const upload = 'https://creator.example.com/content/upload';
const editor = 'https://creator.example.com/content/edit?draft_id=old-1';

test('单平台更新不能退化为上传，已定时和已发布的任务始终受保护', () => {
  assert.equal(draftAction('draft', 'draft'), 'skip');
  assert.equal(draftAction('draft-update', 'draft'), 'update');
  assert.equal(draftAction('draft-update', 'failed'), 'skip');
  assert.equal(draftAction('draft-update'), 'skip');
  assert.equal(draftAction('draft-reupload', 'draft'), 'upload');
  assert.equal(draftAction('draft-reupload', 'planned'), 'skip');
  for (const mode of ['draft', 'draft-force', 'draft-update', 'draft-reupload'] as const) {
    assert.equal(draftAction(mode, 'published'), 'skip');
    assert.equal(draftAction(mode, 'scheduled'), 'skip');
  }
});

test('批量覆盖只校验需要执行的平台，更新原稿不依赖本地视频上传条件', () => {
  const tasks = [
    { platform: 'douyin', state: 'draft' },
    { platform: 'shipinhao', state: 'published' },
    { platform: 'xiaohongshu', state: 'planned' },
    { platform: 'bilibili', state: 'scheduled' }
  ] as const;
  const platforms = tasks.map(task => task.platform);
  assert.deepEqual(draftPlan(platforms, 'draft', tasks).targets, ['xiaohongshu']);
  const mixed = draftPlan(platforms, 'draft-force', tasks);
  assert.deepEqual(mixed.targets, ['douyin', 'xiaohongshu']);
  assert.equal(mixed.actions.get('douyin'), 'update');
  assert.equal(mixed.actions.get('xiaohongshu'), 'upload');
  assert.equal(mixed.needsUpload, true);
  assert.equal(draftPlan(['douyin', 'bilibili'], 'draft-force', tasks).needsUpload, false);
});

test('原稿匹配核对标题、正文、项目和草稿编号，兼容旧版本仅有标题的记录', () => {
  const fields = { title: '第一期', body: '我的文案\n\n#主题' };
  const page = { projectId: 10, owner: 10, url: editor, upload };
  const previous = { filledTitle: '第一期', draft: { bodyHash: draftBodyHash('我的文案\u200b #主题'), url: editor } };
  assert.equal(checkDraftIdentity(fields, previous, page), true);
  assert.equal(checkDraftIdentity(fields, { filledTitle: '第一期' }, page), true);
  assert.equal(checkDraftIdentity(null, previous, page), false);
  assert.equal(checkDraftIdentity(fields, { filledTitle: '' }, page), false);
  assert.equal(checkDraftIdentity({ ...fields, title: '另一期' }, previous, page), false);
  assert.equal(checkDraftIdentity({ ...fields, body: '其他正文' }, previous, page), false);
  assert.equal(checkDraftIdentity(fields, previous, { ...page, owner: 11 }), false);
  assert.equal(checkDraftIdentity(fields, previous, { ...page, url: editor.replace('old-1', 'old-2') }), false);
  assert.equal(checkDraftIdentity(fields, previous, { ...page, url: 'https://creator.example.com/search' }), false);
  assert.equal(matchesDraft(fields, '第一期', draftBodyHash('')), false);
  assert.equal(matchesDraft({ ...fields, body: '\n' }, '第一期', draftBodyHash('')), true);
});

test('仅保存同源带唯一草稿编号的编辑地址，过滤其他参数和普通上传入口', () => {
  assert.equal(draftEditorUrl(`${editor}&source=app`, upload), editor);
  assert.equal(draftEditorUrl(`${upload}?draftId=123`, upload), `${upload}?draftId=123`);
  for (const value of [
    upload, `${upload}?id=123`, `${editor}#other`, `${editor}&draftId=123`,
    'https://creator.example.com//other.example.com/edit?draft_id=123',
    'https://creator.example.com/home?draft_id=123', 'https://other.example.com/edit?draft_id=123'
  ]) assert.equal(draftEditorUrl(value, upload), '');
});

test('多平台任务每个平台只跟随一次，旧进度、跳过和完成通知不会切回平台', () => {
  const track = trackDraftProgress(10);
  const progress: VideoPublishProgress = {
    jobId: 'batch', projectId: 10, platform: 'douyin', status: 'uploading', message: '', at: ''
  };
  assert.equal(track({ ...progress, projectId: 20 }), 'ignore');
  assert.equal(track({ ...progress, status: 'pending' }), 'refresh');
  assert.equal(track(progress), 'follow');
  assert.equal(track({ ...progress, status: 'filling' }), 'refresh');
  assert.equal(track({ ...progress, platform: 'bilibili', status: 'draft' }), 'refresh');
  assert.equal(track({ ...progress, platform: 'shipinhao', status: 'filling' }), 'follow');
  assert.equal(track(progress), 'refresh');
  assert.equal(track({ ...progress, status: 'failed' }), 'refresh');
  assert.equal(track({ ...progress, jobId: 'other', platform: 'xiaohongshu' }), 'ignore');
});
