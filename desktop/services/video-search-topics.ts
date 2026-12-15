import type { VideoSearchRow, VideoTopicSummary } from '../shared.ts';

const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const common = new Set('一个 一起 自己 什么 怎么 怎样 为什么 如何 这个 这些 真的 这样 就是 可以 还是 今天 一定 大家 视频 作品 笔记 分享 热门 推荐 教程 技巧 攻略 干货 系列 日常 生活 记录 发现 抖音 小红书 生成 制作'.split(' '));
const photography = /拍摄|拍照|取景|构图|运镜|出片/;

function clean(value: string) {
  return value.normalize('NFKC').replace(/https?:\/\/\S+|@\S+/gi, '').replace(/\s+/g, ' ').trim();
}

function phrases(content: string, keyword: string) {
  const terms = new Set<string>();
  const add = (term: string) => {
    if (term.length >= 2 && term.length <= 16 && /\p{L}/u.test(term) && !keyword.includes(term) && !common.has(term)) terms.add(term);
  };
  for (const match of content.matchAll(/#([\p{L}\p{N}_]+)/gu)) add(match[1]);
  if (photography.test(content) && !photography.test(keyword)) add('拍摄');
  let previous = '';
  for (const { segment, isWordLike } of segmenter.segment(content)) {
    if (!isWordLike || common.has(segment) || keyword.includes(segment) || /^[的了在有是和与就我你他都也不这那吗]$/.test(segment)) {
      previous = '';
      continue;
    }
    add(segment);
    if (previous) add(previous + segment);
    previous = segment;
  }
  return terms;
}

function shootingAngle(title: string) {
  if (/对比|区别|怎么选|测评|评测|实测|\bvs\b/i.test(title)) return '把两种选择放进同一场景实测，最后讲清各自适合谁。';
  if (/避坑|误区|别再|踩坑|错误|翻车/.test(title)) return '先演一遍容易出错的做法，再用同一场景示范怎么改。';
  if (photography.test(title)) return '先放成片，再回到现场，拆解机位、光线和动作。';
  if (/怎么|如何|教程|步骤|入门|攻略|技巧|方法/.test(title)) return '先演示新手最容易卡住的一步，再带着观众做一遍。';
  if (/为什么|原因|真相|究竟/.test(title)) return '用一个具体例子提出问题，再把已知事实和猜测分开讲。';
  if (/日出|日落|黄昏|清晨|夜景/.test(title)) return '固定机位拍下光线变化，剪成一段从等待到最佳时刻的延时。';
  if (/散步|漫步|徒步|骑行|路线/.test(title)) return '用第一视角走一遍路线，标出起点、最值得停留的一处和终点。';
  return `以「${title}」为题，先给一个特写，再拉远揭晓现场，请观众说说第一眼看到了什么。`;
}

export function videoSearchTopics(rows: VideoSearchRow[], keyword: string): VideoTopicSummary[] {
  const query = clean(keyword).toLowerCase();
  const headlines = new Map<string, string>();
  const groups = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const row of rows) {
    const title = clean(row.title).replace(/^(?:小红书视频笔记|抖音视频 \d+|无标题)$/, '');
    const description = clean(row.description);
    const content = title && title !== description ? `${title} ${description}`.trim() : title || description;
    const lead = title.toLowerCase() === query && description ? description : title || description;
    const headline = lead.replace(/#[^#\s]+/g, '').trim() || content.replaceAll('#', ' ').trim();
    const key = headline.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    if (key.length < 2 || !/\p{L}/u.test(key) || seen.has(key) || headline.toLowerCase() === query) continue;
    seen.add(key);
    headlines.set(row.id, headline.length > 36 ? `${headline.slice(0, 35)}…` : headline);
    for (const term of phrases(content.toLowerCase(), query)) {
      const ids = groups.get(term) ?? [];
      ids.push(row.id);
      groups.set(term, ids);
    }
  }
  const recurring = [...groups].filter(([, ids]) => ids.length > 1)
    .sort(([left, first], [right, second]) => Number(first.length === headlines.size) - Number(second.length === headlines.size)
      || second.length - first.length || right.length - left.length);
  const topics: VideoTopicSummary[] = [];
  const used = new Set<string>();
  for (const [term, ids] of recurring) {
    const sourceIds = ids.filter(id => !used.has(id));
    if (sourceIds.length < 2) continue;
    const title = term.includes(query) ? term : `${keyword} · ${term}`;
    const pair = `「${headlines.get(sourceIds[0])}」和「${headlines.get(sourceIds[1])}」`;
    const angle = photography.test(term)
      ? `结合${pair}，同一场景换两个机位，展示构图差异。`
      : `对照${pair}，用一个场景讲清两者的共同点和差异。`;
    topics.push({ title, angle, sourceIds });
    for (const id of sourceIds) used.add(id);
    if (topics.length === 3) return topics;
  }
  for (const [id, title] of headlines) {
    if (used.has(id)) continue;
    topics.push({ title, angle: shootingAngle(title), sourceIds: [id] });
    if (topics.length === 3) break;
  }
  return topics;
}
