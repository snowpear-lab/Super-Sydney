import type { VideoSearchRow, VideoSearchStats } from '../shared.ts';
import { parseMetricNumber } from './metric-number.ts';

export type VideoSearchMetric = Exclude<keyof VideoSearchStats, 'heatSource'>;

const indicators = {
  heat: ['热度|人气|热力值', '.heat, .heat-count, .hot-count, [data-e2e="video-heat"]'],
  views: ['播放量?|次播放|次观看|观看次数|views?', '.play-count, .view-count, [data-e2e="video-play-count"], .bili-video-card__stats--left .bili-video-card__stats--item:first-child'],
  likes: ['点赞数?|获赞|赞|likes?', '.like-wrapper, .like-count, .likes, [data-e2e="video-like-count"], [class*="like-count"]'],
  comments: ['评论数?|条评论|comments?', '.comment-count, .comments, [data-e2e="video-comment-count"], [class*="comment-count"]'],
  favorites: ['收藏数?|次收藏|favorites?', '.collect-count, .favorite-count, .favorites, [data-e2e="video-collect-count"], [class*="collect-count"]']
} as const;

const count = '(\\d+(?:[,，]\\d{3})*(?:\\.\\d+)?(?:\\s*[万亿wkm])?\\+?)';
const numberOnly = new RegExp(`^${count}$`, 'i');
const names = Object.values(indicators).map(([labels]) => labels).join('|');
const pairs = new RegExp(`(?:^|[\\s·|,，])(?:(${names})[：:\\s]*${count}|${count}\\s*(${names}))(?=$|[\\s·|,，])`, 'gi');

type Indicator = keyof typeof indicators;
const keys = Object.keys(indicators) as Indicator[];
const named = keys.map(key => ({ key, pattern: new RegExp(`^(?:${indicators[key][0]})$`, 'i') }));

export function readVideoSearchStats(surface: HTMLElement, visible: (element: Element) => boolean): VideoSearchStats {
  const values: Record<Indicator, number | null> = { heat: null, views: null, likes: null, comments: null, favorites: null };
  for (const key of keys) {
    for (const element of surface.querySelectorAll<HTMLElement>(indicators[key][1])) {
      if (!visible(element)) continue;
      const value = element.innerText?.trim();
      if (value && numberOnly.test(value)) {
        values[key] = parseMetricNumber(value);
        break;
      }
    }
  }
  for (const element of surface.querySelectorAll<HTMLElement>('[aria-label], [title], [class*="stat"], [class*="metric"], span, button, div:not(:has(*))')) {
    if (element.closest('h1, h2, h3, .title, .desc, .description, [data-e2e="video-desc"]') || !visible(element)) continue;
    const text = element.innerText?.trim();
    for (const label of [element.getAttribute('aria-label'), element.title, text]) {
      if (!label || label.length > 120) continue;
      const value = numberOnly.test(text) ? `${label} ${text}` : label;
      for (const match of value.matchAll(pairs)) {
        const metric = named.find(({ pattern }) => pattern.test(match[1] ?? match[4]));
        if (metric) values[metric.key] ??= parseMetricNumber(match[2] ?? match[3]);
      }
    }
  }
  const { likes, comments, favorites, heat, views } = values;
  const interactions = [likes, comments, favorites].filter(value => value !== null);
  return {
    likes, comments, favorites,
    heat: heat ?? views ?? (interactions.length ? interactions.reduce((total, value) => total + value) : null),
    heatSource: heat !== null ? '热度' : views !== null ? '播放' : interactions.length ? '互动' : null
  };
}

export function filterVideoResults(rows: VideoSearchRow[], metric: VideoSearchMetric, minimum: number | null, limit: number, balanced = false) {
  const ranked = rows.filter(({ stats }) => minimum === null || (stats[metric] !== null && stats[metric] >= minimum))
    .sort((left, right) => (right.stats[metric] ?? -1) - (left.stats[metric] ?? -1));
  if (!balanced || ranked.length <= limit) return ranked.slice(0, limit);

  // 播放量与互动量量级不同。先取各平台第 1 名，再取第 2 名，入选作品仍按指标降序展示。
  const counts = new Map<string, number>();
  const rounds: VideoSearchRow[][] = [];
  for (const row of ranked) {
    const rank = counts.get(row.platform) ?? 0;
    (rounds[rank] ??= []).push(row);
    counts.set(row.platform, rank + 1);
  }
  const selected = new Set(rounds.flat().slice(0, limit));
  return ranked.filter(row => selected.has(row));
}
