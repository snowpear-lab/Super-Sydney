import { useMemo, useState } from 'react';
import type { VideoCollectionAnchor, VideoCollectionItem, VideoPlatformConfigView, VideoSearchResult } from '../../shared';
import { filterVideoResults, type VideoSearchMetric } from '../../services/video-search-stats';
import { EmptyState } from '../ui';
import { SearchTopics } from './SearchTopics';

const metrics = { heat: '热度', likes: '点赞', comments: '评论', favorites: '收藏' };
const keys = Object.keys(metrics) as VideoSearchMetric[];

export function CollectionResults({ results, keyword, platforms, busy, checked, setChecked, history, source, collect, openPlatform, copy, onTopicAdopt }: {
  results: VideoSearchResult[];
  keyword: string;
  platforms: VideoPlatformConfigView[];
  busy: string;
  checked: string[];
  setChecked: (ids: string[]) => void;
  history: VideoCollectionItem[];
  source: (row: VideoCollectionAnchor) => void;
  collect: (ids: string[]) => void;
  copy: (value: string) => void;
  onTopicAdopt: (idea: string) => void;
  openPlatform: (id: string) => void;
}) {
  const [metric, setMetric] = useState<VideoSearchMetric>('heat');
  const [minimum, setMinimum] = useState('');
  const [limit, setLimit] = useState('20');
  const [balanced, setBalanced] = useState(true);
  const multiple = results.filter(result => result.rows.length).length > 1;
  const rows = useMemo(() => results.flatMap(result => result.rows), [results]);
  const validLimit = Number.isInteger(Number(limit)) && Number(limit) >= 1 && Number(limit) <= 60;
  const validMinimum = Number.isSafeInteger(Number(minimum)) && Number(minimum) >= 0;
  const visible = useMemo(() => validLimit && validMinimum
    ? filterVideoResults(rows, metric, minimum === '' ? null : Number(minimum), Number(limit), multiple && balanced) : [],
    [rows, metric, minimum, limit, validLimit, validMinimum, multiple, balanced]);
  const selected = visible.map(row => row.id).filter(id => checked.includes(id));
  const hiddenChecked = checked.filter(id => !selected.includes(id));
  const saved = new Set(history.filter(item => item.status === 'collected').map(item => item.id));
  const disabled = Boolean(busy);
  const selectMetric = (value: VideoSearchMetric) => {
    setMetric(value);
    setMinimum('');
  };

  return <div className="collector-results">
    <div className="collector-controls collector-filters">
      <label>从高到低
        <select className="input" value={metric} disabled={disabled} aria-label="筛选指标"
          onChange={event => selectMetric(event.target.value as VideoSearchMetric)}>
          {keys.map(key => <option value={key} key={key}>{metrics[key]}</option>)}
        </select>
      </label>
      <label>最低值
        <input type="number" min={0} className="input" placeholder="不限" value={minimum} disabled={disabled}
          aria-invalid={!validMinimum} onChange={event => setMinimum(event.target.value)} />
      </label>
      <label>{multiple && balanced ? '最多显示' : '显示前'}
        <input type="number" min={1} max={60} className="input" aria-label="筛选条数" value={limit} disabled={disabled}
          aria-invalid={!validLimit} onChange={event => setLimit(event.target.value)} />条
      </label>
      {multiple && <label title="各平台轮流选取排名靠前的作品，取消勾选可查看全平台总排名">
        <input type="checkbox" checked={balanced} disabled={disabled} onChange={event => setBalanced(event.target.checked)} />
        各平台均衡显示
      </label>}
      <span className="flow-spacer" />
      {hiddenChecked.length > 0 && <span>另有 {hiddenChecked.length} 条已勾选，当前未显示，不参与本次采集</span>}
      <button type="button" className="button button-primary" disabled={disabled || !selected.length}
        title="下载勾选作品的视频和文案，请只选择有权保存的作品" onClick={() => collect(selected)}>
        {busy === 'collect' ? '正在采集…' : `批量采集（${selected.length}）`}
      </button>
    </div>
    {(!validLimit || !validMinimum) && <div className="site-error" role="alert">
      {!validLimit ? '筛选条数请输入 1–60 的整数' : '最低值请输入非负整数'}
    </div>}
    {results.length > 0 && <div className="collector-controls">
      <span role="status">“{keyword}” · 找到 {rows.length} 条，显示 {visible.length} 条</span>
      {results.map(result => <button key={result.platform} type="button" disabled={disabled}
        className={`button button-quiet button-small${result.error ? ' collector-issue' : ''}`}
        onClick={() => openPlatform(result.platform)}>
        {platforms.find(item => item.id === result.platform)?.label} · {result.error || (result.rows.length ? `${result.rows.length} 条` : '未读到视频，查看网页')}
      </button>)}
    </div>}
    {visible.length > 0 && <SearchTopics key={visible.map(row => row.id).join(',')} rows={visible} keyword={keyword}
      disabled={disabled} source={source} copy={copy} onTopicAdopt={onTopicAdopt} />}
    {busy === 'search' ? <EmptyState compact icon="search" title={`正在各平台搜索“${keyword}”…`} />
      : !results.length ? <EmptyState compact icon="search" title="输入关键词，搜索所选平台" />
      : !rows.length ? <EmptyState compact icon="search" title="暂未读到可直接采集的视频">点击上方平台查看网页，也可以手动选片。</EmptyState>
      : !visible.length ? <EmptyState compact icon="search" title="没有符合条件的作品">调整筛选条件后重试。</EmptyState>
      : <div className="flow-table-wrap">
        <table className="flow-table collector-table" aria-label="跨平台视频搜索结果">
          <thead><tr>
            <th><input type="checkbox" aria-label="全选当前结果" disabled={disabled} checked={selected.length === visible.length}
              ref={node => { if (node) node.indeterminate = selected.length > 0 && selected.length < visible.length; }}
              onChange={event => setChecked(event.target.checked ? [...hiddenChecked, ...visible.map(row => row.id)] : hiddenChecked)} /></th>
            <th>作品 / 作者</th>
            {keys.map(key => <th key={key} aria-sort={metric === key ? 'descending' : 'none'}>
              <button type="button" disabled={disabled} onClick={() => selectMetric(key)}>{metrics[key]}{metric === key && ' ↓'}</button>
            </th>)}
            <th>操作</th>
          </tr></thead>
          <tbody>{visible.map(row => {
            const picked = selected.includes(row.id);
            return <tr key={row.id} className={picked ? 'is-picked' : ''}>
              <td><input type="checkbox" id={`result-${row.id}`} checked={picked} disabled={disabled} aria-label={`选择 ${row.title}`}
                onChange={() => setChecked(picked ? checked.filter(id => id !== row.id) : [...checked, row.id])} /></td>
              <td><label htmlFor={`result-${row.id}`} title={row.title}>{row.title}</label>
                <small>{[row.platformLabel, row.author, saved.has(row.id) && '已采集'].filter(Boolean).join(' · ')}</small></td>
              {keys.map(key => <td key={key} className={metric === key ? 'is-sorted' : ''}>
                {row.stats[key]?.toLocaleString('zh-CN') ?? '—'}
                {key === 'heat' && row.stats.heatSource && <small title="互动为已显示的点赞、评论、收藏之和">{row.stats.heatSource}</small>}
              </td>)}
              <td><button type="button" className="button button-quiet button-small" disabled={disabled} onClick={() => source(row)}>查看原作</button></td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
  </div>;
}
