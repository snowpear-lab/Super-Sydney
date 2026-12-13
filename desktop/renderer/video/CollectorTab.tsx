import { useEffect, useRef, useState } from 'react';
import type { VideoCollectionAnchor, VideoCollectionItem, VideoCollectionProgress } from '../../shared';
import { Icon, readableError, shortTime } from '../ui';
import type { PlatformControls } from './PlatformSettings';
import { usePlatformBrowser } from './usePlatformBrowser';

const statusLabels = { collected: '视频已保存', 'video-unavailable': '未保存视频', failed: '读取失败' };
type Pane = 'web' | 'anchors' | 'history';

export function CollectorTab({ platforms, managePlatforms, overlay, notify, onBusyChange }: PlatformControls & {
  overlay: boolean;
  notify: (message: string) => void;
  onBusyChange: (value: boolean) => void;
}) {
  const [pane, setPane] = useState<Pane>('web');
  const [query, setQuery] = useState('');
  const [excluded, setExcluded] = useState<string[]>([]);
  const [searched, setSearched] = useState<string[]>([]);
  const [anchors, setAnchors] = useState<VideoCollectionAnchor[]>([]);
  const [checked, setChecked] = useState<string[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [history, setHistory] = useState<VideoCollectionItem[]>([]);
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState<VideoCollectionProgress | null>(null);
  const previousPlatforms = useRef(platforms);
  const {
    active, viewState, setViewState, selectPlatform, showExpanded, setExpanded, panelRef, stageRef, expandButtonRef
  } = usePlatformBrowser('collect', platforms, overlay || pane !== 'web', notify);
  const platform = active?.id ?? 'douyin';
  const targets = platforms.filter(item => item.searchUrlTemplate && !excluded.includes(item.id)).map(item => item.id);
  const reportError = (reason: unknown) => notify(readableError(reason));

  useEffect(() => {
    void window.sydney.listVideoCollection().then(setHistory).catch(reason => notify(readableError(reason)));
    return window.sydney.onVideoCollectionProgress(setProgress);
  }, [notify]);

  useEffect(() => {
    const changed = previousPlatforms.current.filter(item => !platforms.includes(item)).map(item => item.id);
    previousPlatforms.current = platforms;
    if (!changed.length) return;
    const remaining = anchors.filter(item => !changed.includes(item.platform));
    setAnchors(remaining);
    setChecked(current => current.filter(id => remaining.some(item => item.id === id)));
    setSearched(current => current.filter(id => !changed.includes(id)));
  }, [platforms]);

  const run = async (name: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(name);
    onBusyChange(true);
    try {
      await action();
    } catch (reason) {
      reportError(reason);
    } finally {
      setBusy('');
      setProgress(null);
      onBusyChange(false);
    }
  };

  const switchPane = (next: Pane) => {
    setExpanded(false);
    setPane(next);
    panelRef.current?.scrollIntoView({ block: 'start' });
  };
  const search = (ids: string[]) => void run('search', async () => {
    if (!query.trim() || !ids.length) return;
    await window.sydney.searchVideoPlatforms(ids, query.trim());
    setSearched(ids);
    setWarnings([]);
    setAnchors([]);
    setChecked([]);
    switchPane('web');
    selectPlatform(ids.includes(platform) ? platform : ids[0]);
  });
  const anchor = (ids: string[]) => void run('anchor', async () => {
    const batch = await window.sydney.anchorVideoPages(ids);
    const remaining = anchors.filter(item => !ids.includes(item.platform));
    setAnchors([...remaining, ...batch.anchors]);
    setChecked(current => current.filter(id => remaining.some(item => item.id === id)));
    setWarnings(batch.warnings);
    switchPane('anchors');
  });
  const collect = () => void run('collect', async () => {
    const items = await window.sydney.collectVideoSelection(checked);
    setHistory(await window.sydney.listVideoCollection());
    setChecked([]);
    const saved = items.filter(item => item.status === 'collected').length;
    const failed = items.filter(item => item.status === 'failed').length;
    setWarnings(items.filter(item => item.status === 'failed').map(item => `${item.platformLabel} · ${item.title} · ${item.error}`));
    switchPane('history');
    notify(`已保存 ${saved} 条视频，${items.length - saved - failed} 条仅保留文字或来源，${failed} 条读取失败`);
  });
  const source = (item: VideoCollectionAnchor) => void run('source', async () => {
    if (!platforms.some(entry => entry.id === item.platform)) throw new Error('该平台已移除，可复制来源地址');
    switchPane('web');
    selectPlatform(item.platform, false);
    const next = await window.sydney.openVideoCollectionSource(item.platform, item.url);
    setViewState(next);
  });
  const go = (action: 'home' | 'back' | 'reload') => void run('go', async () => {
    setViewState(await window.sydney.videoCollectionViewGo(platform, action));
  });
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => notify('已复制')).catch(reportError);
  const toggle = (id: string) => setChecked(current => current.includes(id)
    ? current.filter(value => value !== id) : [...current, id]);

  return <section className="collector-panel" ref={panelRef} aria-label="视频数据采集">
    <form className="collector-search" onSubmit={event => { event.preventDefault(); search(targets); }}>
      <div className="collector-controls">
        <input className="input" type="search" aria-label="跨平台搜索关键词" placeholder="输入关键词，在所选平台搜索视频和文案"
          maxLength={120} value={query} onChange={event => setQuery(event.target.value)} />
        <button className="button button-primary" disabled={Boolean(busy) || !targets.length || !query.trim()} type="submit">
          搜索 {targets.length} 个平台
        </button>
        <button className="button button-secondary" type="button" disabled={Boolean(busy)} onClick={managePlatforms}>添加 / 管理平台</button>
      </div>
      <div className="publisher-targets" aria-label="搜索平台">
        <span>搜索范围</span>
        {platforms.map(item => <label key={item.id} className={targets.includes(item.id) ? 'is-checked' : ''}>
          <input type="checkbox" disabled={Boolean(busy) || !item.searchUrlTemplate} checked={targets.includes(item.id)}
            onChange={() => setExcluded(current => current.includes(item.id)
              ? current.filter(value => value !== item.id) : [...current, item.id])} />
          {item.label}{!item.searchUrlTemplate && ' · 网页内搜索'}
        </label>)}
      </div>
    </form>

    <div className="collector-controls" role="group" aria-label="查看采集内容">
      {([['web', '平台网页'], ['anchors', `待确认 ${anchors.length}`], ['history', `采集记录 ${history.length}`]] as const)
        .map(([key, label]) => <button key={key} type="button" className="button button-quiet button-small"
          aria-pressed={pane === key} onClick={() => switchPane(key)}>{label}</button>)}
      <span className="flow-spacer" />
      {progress && <span className="collector-progress" role="status">正在采集 {progress.index}/{progress.total} · {progress.title}</span>}
      {pane === 'web' && searched.length > 1 && <button type="button" className="button button-secondary button-small"
        disabled={Boolean(busy)} onClick={() => anchor(searched)}>锚定本次搜索的 {searched.length} 个平台</button>}
    </div>

    <div hidden={pane !== 'web'}>
      <div className="collector-platforms" role="group" aria-label="切换采集网页">
        {platforms.map(item => <button key={item.id} type="button" aria-pressed={platform === item.id}
          className={`publisher-platform-tab ${platform === item.id ? 'is-active' : ''}`}
          disabled={Boolean(busy)} onClick={() => selectPlatform(item.id)}>
          <span>{item.label}</span>{searched.includes(item.id) && <small>本次搜索</small>}
        </button>)}
      </div>
      <div className="publisher-browser-slot">
        <div className={`publisher-browser${showExpanded ? ' is-expanded' : ''}`}>
          <div className="site-bar publisher-toolbar" role="group" aria-label="采集窗口工具栏">
            {showExpanded && <select className="input" aria-label="切换采集平台" value={platform} disabled={Boolean(busy)}
              onChange={event => selectPlatform(event.target.value)}>
              {platforms.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>}
            <button type="button" className="button button-quiet button-small" disabled={Boolean(busy) || !viewState?.canGoBack} onClick={() => go('back')}>后退</button>
            <button type="button" className="button button-quiet button-small" disabled={Boolean(busy)} onClick={() => go('reload')}>刷新</button>
            <button type="button" className="button button-quiet button-small" disabled={Boolean(busy)} onClick={() => go('home')}>首页</button>
            {active?.searchUrlTemplate && <button type="button" className="button button-quiet button-small"
              disabled={Boolean(busy) || !query.trim()} onClick={() => search([platform])}>只搜当前平台</button>}
            <span className="collector-page-title" title={viewState?.url}>{viewState?.loading ? '正在载入…' : viewState?.title || active?.label}</span>
            <button type="button" className="button button-secondary button-small" aria-expanded={showExpanded}
              ref={expandButtonRef} onClick={() => setExpanded(!showExpanded)}>
              <Icon name={showExpanded ? 'x' : 'window'} size={14} />{showExpanded ? '收起网页' : '展开网页'}
            </button>
            <button type="button" className="button button-primary button-small" disabled={Boolean(busy) || !active || viewState?.loading}
              onClick={() => anchor([platform])}>锚定当前页</button>
          </div>
          {viewState?.error && <p role="alert" className="site-error">{viewState.error}</p>}
          <div className="site-stage publisher-stage" ref={stageRef}>
            <p className="site-stage-hint">正在打开{active?.label}…</p>
          </div>
        </div>
      </div>
    </div>

    {pane !== 'web' && warnings.length > 0 && <div className="site-error" role="alert">{warnings.join('　')}</div>}
    {pane === 'anchors' && <>
      <div className="collector-controls">
        <button type="button" className="button button-secondary button-small" disabled={Boolean(busy) || !anchors.length}
          onClick={() => setChecked(checked.length ? [] : anchors.slice(0, 60).map(item => item.id))}>
          {checked.length ? '清空选择' : anchors.length > 60 ? '选择前 60 条' : '全选'}
        </button>
        <span>仅采集勾选的作品，每次最多 60 条。请确认有权保存所选内容。</span>
        <span className="flow-spacer" />
        <button type="button" className="button button-primary" disabled={Boolean(busy) || !checked.length}
          onClick={collect}>{busy === 'collect' ? '采集中…' : `确认采集 ${checked.length} 条`}</button>
      </div>
      {!anchors.length && <p className="site-privacy">在平台网页中打开搜索结果或视频详情，等内容显示后点击「锚定当前页」。</p>}
      <ul className="collector-list">
        {anchors.map(item => <li key={item.id} className={checked.includes(item.id) ? 'is-selected' : ''}>
          <label>
            <input type="checkbox" checked={checked.includes(item.id)} onChange={() => toggle(item.id)}
              disabled={Boolean(busy) || (checked.length >= 60 && !checked.includes(item.id))} />
            <span><small>{[item.platformLabel, item.author, item.metrics].filter(Boolean).join(' · ')}</small>
              <strong>{item.title}</strong>{item.description && <span>{item.description}</span>}
            </span>
          </label>
          <button type="button" className="button button-quiet button-small" disabled={Boolean(busy)} title={item.url}
            onClick={() => source(item)}>查看原作</button>
        </li>)}
      </ul>
    </>}

    {pane === 'history' && <>
      {!history.length && <p className="site-privacy">确认采集后，视频文件、可读取的文案和来源链接会保存在本机。</p>}
      <ul className="collector-list">
        {history.map(item => <li key={item.id}>
          <div className="collector-copy">
            <small>{[item.platformLabel, item.author, item.metrics, shortTime(item.collectedAt), statusLabels[item.status]].filter(Boolean).join(' · ')}</small>
            <strong>{item.title}</strong>
            {item.copyText && <p>{item.copyText}</p>}
            {item.error && <p className="site-error">{item.error}</p>}
            <div className="publisher-pack-actions">
              {item.videoPath && <button type="button" className="button button-secondary button-small" title={item.videoPath}
                onClick={() => void window.sydney.revealCollectedVideo(item.id).catch(reportError)}>定位视频文件</button>}
              {item.copyText && <button type="button" className="button button-secondary button-small" onClick={() => copy(item.copyText)}>复制文案</button>}
              <button type="button" className="button button-quiet button-small" onClick={() => copy(item.url)}>复制来源</button>
              <button type="button" className="button button-quiet button-small" disabled={Boolean(busy)}
                title={item.url} onClick={() => source(item)}>查看原作</button>
            </div>
          </div>
        </li>)}
      </ul>
    </>}
  </section>;
}
