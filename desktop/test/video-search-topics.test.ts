import assert from 'node:assert/strict';
import test from 'node:test';
import { videoSearchTopics } from '../services/video-search-topics.ts';
import { summarizeVideoSearchResults } from '../services/video-topic-summary.ts';
import type { VideoSearchRow } from '../shared.ts';

function card(id: string, title: string, description = ''): VideoSearchRow {
  return {
    id, title, description, platform: 'douyin', platformLabel: '抖音', author: '示例作者',
    url: `https://example.invalid/${id}`, metrics: '页面原始文本',
    stats: { heat: 0, heatSource: '互动', likes: 0, comments: null, favorites: null }
  };
}

test('自动归纳以重复主题为先，保留相关原作，单条线索按当前排序补足三个', () => {
  const rows = [card('first', '海边漫步'), card('second', '海边拍摄指南'), card('third', '夏日海边取景技巧'),
    card('fourth', '日落时分的海边'), card('fifth', '海边路线')];
  const ideas = videoSearchTopics(rows, '海边');
  assert.deepEqual(ideas.map(idea => idea.sourceIds), [['second', 'third'], ['first'], ['fourth']]);
  assert.match(ideas[0].title, /海边.*拍摄/);
  assert.match(ideas[0].angle, /取景/);
  assert.equal(new Set(ideas.map(idea => idea.angle)).size, 3);
  assert.deepEqual(videoSearchTopics(rows.slice(0, 1), '海边').map(idea => idea.title), ['海边漫步']);
});

test('排除所有作品共用的泛词，避免大组淹没具体需求', () => {
  const rows = [card('a', '早餐', '早餐燕麦搭配'), card('b', '早餐燕麦怎么选'),
    card('c', '早餐鸡蛋做法'), card('d', '早餐鸡蛋怎么吃')];
  const ideas = videoSearchTopics(rows, '饮食');
  assert.deepEqual(ideas.map(idea => idea.sourceIds), [['a', 'b'], ['c', 'd']]);
});

test('从简介、标签提取话题，忽略占位标题、重复作品及单条作品内重复出现的词', () => {
  const rows = [card('a', '海边散步', '#逆光人像 #逆光人像'), card('b', '海边日落', '拍一组 #逆光人像'),
    card('c', '海边日落！'), card('d', '小红书视频笔记'), card('e', '抖音视频 123')];
  const topics = videoSearchTopics(rows, '海边');
  assert.equal(topics.length, 1);
  assert.match(topics[0].title, /逆光人像/);
  assert.deepEqual(topics[0].sourceIds, ['a', 'b']);
  assert.deepEqual(videoSearchTopics(rows.slice(3), '海边'), []);
  assert.deepEqual(videoSearchTopics([], '海边'), []);
});

const config = { apiKey: 'fixture', model: 'fixture', baseUrl: 'https://model.invalid' };
const topic = { title: '怎么拍好海边日落？', angle: '比较前后两次曝光。', hook: '别急着按快门。', sources: [2, 1] };
const reply = (topics: unknown[]) => Response.json({ choices: [{ message: { content: JSON.stringify({ topics }) } }] });

test('AI 只接收搜索摘要，不发作品链接或作者，保持缺失指标与零的区别，引用映射回原作', async () => {
  const rows = [card('first', '日落', '日落'), card('second', '拍摄', '逆光怎么拍')];
  const results = await summarizeVideoSearchResults(rows, config, async (_url, init) => {
    const { messages } = JSON.parse(String(init?.body));
    assert.doesNotMatch(messages[1].content, /示例作者|example.invalid|页面原始文本|first/);
    const data = JSON.parse(messages[1].content);
    assert.equal(data[0].description, undefined);
    assert.equal(data[1].description, '逆光怎么拍');
    assert.deepEqual(data[0].stats, rows[0].stats);
    return reply([null, { ...topic, sources: [2, 2, 0, 55, '1', -1, 1] }, topic,
      { ...topic, title: '无依据', sources: [44] }, { ...topic, hook: '' }]);
  });
  assert.deepEqual(results, [{ title: topic.title, angle: topic.angle, hook: topic.hook, sourceIds: ['second', 'first'] }]);
});

test('AI 不配置密钥时不请求，模型没有给出有效索引时明确失败', async () => {
  const rows = [card('first', '海边')];
  await assert.rejects(summarizeVideoSearchResults(rows, { ...config, apiKey: '' }, async () => assert.fail()), /设置/);
  await assert.rejects(summarizeVideoSearchResults(rows, config, async () => reply([{ ...topic, sources: [3] }])), /作品依据/);
});
