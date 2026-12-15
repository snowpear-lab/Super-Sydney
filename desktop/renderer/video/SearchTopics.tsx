import { useMemo, useState } from 'react';
import type { VideoSearchRow, VideoTopicSummary } from '../../shared';
import { videoSearchTopics } from '../../services/video-search-topics';
import { Icon, readableError } from '../ui';

export function SearchTopics({ rows, keyword, disabled, source, copy, onTopicAdopt }: {
  rows: VideoSearchRow[];
  keyword: string;
  disabled: boolean;
  source: (row: VideoSearchRow) => void;
  copy: (value: string) => void;
  onTopicAdopt: (idea: string) => void;
}) {
  const local = useMemo(() => videoSearchTopics(rows, keyword), [rows, keyword]);
  const [generated, setGenerated] = useState<VideoTopicSummary[] | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(true);
  const topics = generated ?? local;
  const summarize = async () => {
    setWorking(true);
    setError('');
    setExpanded(true);
    try {
      setGenerated(await window.sydney.summarizeVideoTopics(rows.map(row => row.id)));
    } catch (reason) {
      setError(readableError(reason));
    } finally {
      setWorking(false);
    }
  };
  if (!topics.length) return null;
  return <section className="collector-topics" aria-label="搜索选题">
    <div className="collector-controls">
      <strong>{topics.some(topic => topic.sourceIds.length > 1) ? '热点选题' : '选题灵感'}</strong>
      <span>{generated ? 'AI 提炼' : '本地归纳'} · 当前 {rows.length} 条作品</span>
      <span className="flow-spacer" />
      <button type="button" className="button button-secondary button-small" disabled={disabled || working}
        title="将当前作品的标题、简介、平台和指标发给内容模型，提炼选题和开场白" onClick={summarize}>
        <Icon name="wand" size={14} />{working ? '正在提炼…' : generated ? '重新提炼' : 'AI 提炼选题'}
      </button>
      <button type="button" className="button button-quiet button-small" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '展开'}</button>
    </div>
    {error && <div className="site-error" role="alert">{error}</div>}
    {expanded && <ol>{topics.map(topic => {
      const references = rows.filter(row => topic.sourceIds.includes(row.id));
      const idea = [topic.title, topic.angle, topic.hook && `开场白「${topic.hook}」`].filter(Boolean).join(' · ');
      return <li key={`${topic.sourceIds[0]}-${topic.title}`}>
        <strong>{topic.title}</strong>
        <p>{topic.angle}</p>
        {topic.hook && <p className="collector-hook">“{topic.hook}”</p>}
        <div className="collector-controls">
          <button type="button" className="button button-secondary button-small" disabled={disabled}
            onClick={() => onTopicAdopt(idea)}>用于视频</button>
          <button type="button" className="button button-quiet button-small" onClick={() => copy(idea)}>复制选题</button>
        </div>
        <details>
          <summary>{references.length === 1 ? '单条线索' : `${references.length} 条相关作品`} · {references[0].platformLabel}
            {new Set(references.map(row => row.platform)).size > 1 && '等平台'}</summary>
          {references.map(row => <button type="button" key={row.id} disabled={disabled} onClick={() => source(row)}>
            {row.platformLabel} · {row.title}{row.stats.heatSource && ` · ${row.stats.heatSource} ${row.stats.heat?.toLocaleString('zh-CN')}`}
          </button>)}
        </details>
      </li>;
    })}</ol>}
  </section>;
}
