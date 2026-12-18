import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { VideoCollectionAnchor, VideoCollectionItem, VideoCollectionProgress, VideoSearchResult } from '../../shared';
import { isVideoSearchPage } from '../../services/video-search';
import { Icon, KeepAlive, readableError, shortTime } from '../ui';
import { CollectionResults } from './CollectionResults';
import type { PlatformControls } from './PlatformSettings';
import { usePlatformBrowser } from './usePlatformBrowser';

const statusLabels = { collected: '视频已保存', 'video-unavailable': '未保存视频', 'copy-unavailable': '仅保存视频', failed: '读取失败' };
type Pane = 'results' | 'web' | 'anchors' | 'history';

export function CollectorTab({ platforms, managePlatforms, navigation, overlay, notify, onBusyChange, onTopicAdopt }: PlatformControls & {
  navigation?: ReactNode;
  overlay: boolean;
  notify: (message: string) => void;
  onBusyChange: (value: boolean) => void;
  onTopicAdopt: (idea: string) => void;
}) {
  const [pane, setPane] = useState<Pane>('web');
  const [query, setQuery] = useState('');
  const [excluded, setExcluded] = useState<string[]>([]);
  const [scopeOpen, setScopeOpen] = useState(false);
  const scopeButton = useRef<HTMLButtonElement>(null);
  const [searched, setSearched] = useState<VideoSearchResult[]>([]);
  const [keyword, setKeyword] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const [anchors, setAnchors] = useState<VideoCollectionAnchor[]>([]);
  const [warnings, setWarnings] = useState<VideoCollectionItem[]>([]);
  const [history, setHistory] = useState<VideoCollectionItem[]>([]);
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState<VideoCollectionProgress | null>(null);
  const {
    active, viewState, setViewState, selectPlatform, showExpanded, setExpanded, panelRef, stageRef, expandButtonRef
  } = usePlatformBrowser('collect', platforms, overlay || pane !== 'web', notify);
  const platform = active?.id ?? 'douyin';
  const targets = platforms.filter(item => !excluded.includes(item.id)).map(item => item.id);
  const scopeLabel = !targets.length ? '选择平台' : targets.length === platforms.length ? '全部平台'
    : targets.length === 1 ? platforms.find(item => item.id === targets[0])?.label : `已选 ${targets.length} 个平台`;
  const currentResult = searched.find(item => item.platform === platform);
  const searchError = currentResult?.error;
  const canRefresh = currentResult && viewState?.platform === platform && isVideoSearchPage(platform, viewState.url, keyword);
  const reportError = (reason: unknown) => notify(readableError(reason));

  useEffect(() => {
    setSearched([]);
    setChecked([]);
  }, [platforms]);

  useEffect(() => {
    void window.sydney.listVideoCollection().then(setHistory).catch(reason => notify(readableError(reason)));
    const stopProgress = window.sydney.onVideoCollectionProgress(setProgress);
    const stopSelection = window.sydney.onVideoAnchorsChanged(setAnchors);
    void window.sydney.setVideoPicker(false).then(setAnchors).catch(reason => notify(readableError(reason)));
    return () => { stopProgress(); stopSelection(); };
  }, [notify]);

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
    setScopeOpen(false);
    setExpanded(false);
    setPane(next);
    panelRef.current?.scrollIntoView({ block: 'start' });
  };
  const enablePicker = async (enabled: boolean) => {
    setAnchors(await window.sydney.setVideoPicker(enabled));
    setPicking(enabled);
  };
  const search = (ids: string[]) => void run('search', async () => {
    if (!query.trim() || !ids.length) return;
    switchPane('results');
    selectPlatform(ids.includes(platform) ? platform : ids[0], false);
    setSearched([]);
    setKeyword(query.trim());
    setChecked([]);
    const results = await window.sydney.searchVideoPlatforms(ids, query.trim());
    setSearched(results);
    await enablePicker(true);
  });
  const returnToResults = () => {
    if (!canRefresh) return switchPane('results');
    void run('refresh', async () => {
      const result = await window.sydney.refreshVideoSearch(platform, keyword);
      if (result.error) {
        notify(result.error);
        switchPane('results');
        return;
      }
      setSearched(current => current.map(item => item.platform === platform
        ? { ...result, rows: [...item.rows, ...result.rows] } : item));
      switchPane('results');
      if (!result.rows.length && !currentResult.rows.length) {
        notify('本页没有可直接采集的作品，请在网页中点选视频锚定');
      }
    });
  };
  const remove = (items: VideoCollectionAnchor[]) => void run('remove', () =>
    window.sydney.removeVideoAnchors(items.map(item => item.id)));
  const collect = (retryId?: string, resultIds?: string[]) => void run(retryId || 'collect', async () => {
    const items = retryId ? await window.sydney.retryVideoCollection(retryId)
      : resultIds ? await window.sydney.collectVideoResults(resultIds)
      : await window.sydney.collectVideoSelection(anchors.map(item => item.id));
    if (resultIds) setChecked(current => current.filter(id => !items.some(item => item.id === id && item.status === 'collected')));
    setHistory(await window.sydney.listVideoCollection());
    const saved = items.filter(item => item.videoPath).length;
    const texts = items.filter(item => item.copyPath).length;
    setWarnings(items.filter(item => item.error));
    switchPane('history');
    const previous = retryId && history.find(item => item.id === retryId);
    if (previous && previous.platform === 'xiaohongshu' && previous.videoPath && items[0]?.videoPath) {
      notify(previous.videoPath === items[0].videoPath ? '抽检未发现小红书水印，已保留原文件' : '已另存新视频，原文件已保留');
    } else notify(`已保存 ${saved} 个视频文件和 ${texts} 份 TXT`);
  });
  const saveCopy = (id: string) => void run('copy', async () => {
    const item = await window.sydney.saveCollectedCopy(id);
    setHistory(current => current.map(record => record.id === id ? item : record));
    setWarnings(current => current.filter(record => record.id !== id));
    notify(item.copySource === 'title' ? '已将作品标题保存为 TXT' : '已保存文案 TXT');
  });
  const source = (item: VideoCollectionAnchor) => void run('source', async () => {
    if (!platforms.some(entry => entry.id === item.platform)) throw new Error('该平台已移除，可复制来源地址');
    switchPane('web');
    selectPlatform(item.platform, false);
    const next = await window.sydney.openVideoCollectionSource(item.platform, item.url);
    setViewState(next);
  });
  const webAction = (action: string) => {
    if (action === 'search') return search([platform]);
    if (action === 'home' || action === 'back' || action === 'reload') void run('go', async () => {
      setViewState(await window.sydney.videoCollectionViewGo(platform, action));
    });
  };
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => notify('已复制')).catch(reportError);

  return <section className={`collector-panel${pane === 'web' ? ' is-browsing' : ''}`} ref={panelRef} aria-label="视频数据采集">
    <form className="collector-search" onSubmit={event => { event.preventDefault(); search(targets); }}>
      {navigation}
      <select className="input collector-pane" aria-label="查看采集内容" value={pane} disabled={Boolean(busy)}
        onChange={event => switchPane(event.target.value as Pane)}>
        <option value="web">平台网页</option>
        <option value="results">搜索结果</option>
        <option value="anchors">待确认 {anchors.length}</option>
        <option value="history">采集记录 {history.length}</option>
      </select>
      <input className="input" type="search" aria-label="跨平台搜索关键词" placeholder="输入关键词，跨平台查找视频"
        disabled={Boolean(busy)} maxLength={120} value={query} onChange={event => setQuery(event.target.value)} />
      <div className="collector-scope" onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setScopeOpen(false);
      }} onKeyDown={event => {
        if (event.key === 'Escape') { setScopeOpen(false); scopeButton.current?.focus(); }
      }}>
        <button ref={scopeButton} type="button" className="input collector-scope-trigger" disabled={Boolean(busy)}
          aria-label={`搜索范围：${scopeLabel}`} aria-expanded={scopeOpen} onClick={() => setScopeOpen(!scopeOpen)}>
          {scopeLabel}
        </button>
        {scopeOpen && <div className="publisher-targets" role="group" aria-label="搜索平台" tabIndex={-1}>
          <button type="button" className="button button-quiet button-small" onClick={() => setExcluded([])}>全选</button>
          {platforms.map(item => <label key={item.id} className={targets.includes(item.id) ? 'is-checked' : ''}>
            <input type="checkbox" checked={targets.includes(item.id)}
              onChange={() => setExcluded(current => current.includes(item.id)
                ? current.filter(value => value !== item.id) : [...current, item.id])} />
            {item.label}
          </label>)}
          <button className="button button-quiet button-small" type="button" onClick={() => { setScopeOpen(false); managePlatforms(); }}>添加 / 管理平台</button>
        </div>}
      </div>
      <button className="button button-primary" disabled={Boolean(busy) || !targets.length || !query.trim()} type="submit">
        {busy === 'search' ? '正在站内搜索…' : `搜索 ${targets.length} 个平台`}
      </button>
    </form>

    {progress && <span className="collector-progress" role="status">
      正在采集 {progress.index}/{progress.total}
      {progress.segments && (progress.segments.completed === progress.segments.total
        ? ' · 正在合并视频' : ` · 已下载 ${progress.segments.completed}/${progress.segments.total}`)} · {progress.title}
    </span>}

    <KeepAlive show={pane === 'results'}>
      <CollectionResults results={searched} keyword={keyword} platforms={platforms} busy={busy}
        checked={checked} setChecked={setChecked} history={history} source={source} collect={ids => collect(undefined, ids)}
        copy={copy} onTopicAdopt={onTopicAdopt}
        openPlatform={id => { switchPane('web'); selectPlatform(id, false); }} />
    </KeepAlive>

    <div className="publisher-browser-slot" hidden={pane !== 'web'}>
        <div className={`publisher-browser${showExpanded ? ' is-expanded' : ''}`}>
          <div className="site-bar publisher-toolbar" role="group" aria-label="采集窗口工具栏">
            <select className="input" aria-label="切换采集平台" value={platform} disabled={Boolean(busy)}
              onChange={event => selectPlatform(event.target.value)}>
              {platforms.map(item => {
                const result = searched.find(entry => entry.platform === item.id);
                const count = anchors.filter(entry => entry.platform === item.id).length;
                return <option key={item.id} value={item.id}>{item.label}
                  {result?.error ? ' · 需检查' : result && !count ? ` · ${result.rows.length} 条结果` : ''}
                  {count ? ` · 已选 ${count}` : ''}
                </option>;
              })}
            </select>
            <select className="input collector-actions" aria-label="网页操作" value="" disabled={Boolean(busy)}
              onChange={event => webAction(event.target.value)}>
              <option value="" disabled>网页操作</option>
              <option value="back" disabled={!viewState?.canGoBack}>后退</option>
              <option value="reload">刷新</option>
              <option value="home">首页</option>
              <option value="search" disabled={!query.trim()}>只搜当前平台</option>
            </select>
            <span className="collector-page-title" title={progress?.title || viewState?.url}>
              {progress ? progress.title : viewState?.loading ? '正在载入…' : viewState?.title || active?.label}
            </span>
            <button type="button" className="button button-secondary button-small" aria-expanded={showExpanded}
              ref={expandButtonRef} onClick={() => setExpanded(!showExpanded)}>
              <Icon name={showExpanded ? 'x' : 'window'} size={14} />{showExpanded ? '收起网页' : '展开网页'}
            </button>
            <button type="button" className="button button-secondary button-small" disabled={Boolean(busy) || !active}
              title="点击网页中的「＋ 锚定」选片，再点可取消" aria-pressed={picking}
              onClick={() => void run('picker', () => enablePicker(!picking))}>{picking ? '退出选片' : '选择视频'}</button>
            <button type="button" className="button button-secondary button-small" disabled={Boolean(busy) || !anchors.length}
              onClick={() => switchPane('anchors')} aria-live="polite">核对已选 {anchors.length}</button>
            {searched.length > 0 && <button type="button" className="button button-secondary button-small" disabled={Boolean(busy)}
              onClick={returnToResults}>{canRefresh ? '识别本页并返回' : '返回搜索结果'}</button>}
            <button type="button" className="button button-primary button-small" disabled={Boolean(busy) || !anchors.length}
              title="将已选作品的视频和可读取的文案保存到本机下载目录" onClick={() => collect()} aria-live="polite">
              {busy === 'collect' ? `正在下载 ${progress?.index ?? 1}/${progress?.total ?? anchors.length}` : '下载视频和文案'}
            </button>
          </div>
          {searchError && <div className="site-error collector-warning" role="alert">
            <span>{active?.label} · {searchError}</span>
            <button type="button" className="button button-quiet button-small"
              onClick={() => setSearched(current => current.filter(item => item.platform !== platform))}>知道了</button>
          </div>}
          {viewState?.error && <p role="alert" className="site-error">{viewState.error}</p>}
          <div className="site-stage publisher-stage" ref={stageRef}>
            <p className="site-stage-hint">正在打开{active?.label}…</p>
          </div>
        </div>
    </div>

    {pane === 'anchors' && <>
      <div className="collector-controls">
        <button type="button" className="button button-secondary button-small" disabled={Boolean(busy)}
          onClick={() => switchPane('web')}>继续选片</button>
        <span>确认后从作品页抓取视频和文案，每次最多 60 条。请只选择有权保存的作品。</span>
        <span className="flow-spacer" />
        <button type="button" className="button button-primary" disabled={Boolean(busy) || !anchors.length}
          onClick={() => collect()}>{busy === 'collect' ? '正在抓取并保存…' : `确认下载视频和文案（${anchors.length}）`}</button>
      </div>
      {!anchors.length && <p className="site-privacy">还没有选择视频。回到平台网页，在搜索结果的视频卡片上点击「＋ 锚定」。</p>}
      <ul className="collector-list">
        {anchors.map(item => <li key={item.id}>
          <div className="collector-copy">
            <small>{[item.platformLabel, item.author, item.metrics].filter(Boolean).join(' · ')}</small>
            <strong>{item.title}</strong>{item.description && item.description !== item.title && <span>{item.description}</span>}
          </div>
          <button type="button" className="button button-quiet button-small" disabled={Boolean(busy)} title={item.url}
            onClick={() => source(item)}>查看原作</button>
          <button type="button" className="button button-secondary button-small" disabled={Boolean(busy)}
            aria-label={`移除 ${item.title}`} onClick={() => remove([item])}>移除</button>
        </li>)}
      </ul>
    </>}

    {pane === 'history' && <>
      {warnings.length > 0 && <div role="alert" className="site-error collector-warning">
        <span>有 {warnings.length} 条未完整保存。{warnings[0].error}</span>
        <button type="button" className="button button-quiet button-small" onClick={() => setWarnings([])}>关闭</button>
      </div>}
      {!history.length && <p className="site-privacy">确认采集后，视频文件、可读取的文案和来源链接会保存在本机。</p>}
      <ul className="collector-list">
        {history.map(item => <li key={item.id}>
          <div className="collector-copy">
            <small>{[item.platformLabel, item.author, item.metrics, shortTime(item.collectedAt),
              statusLabels[item.status],
              item.copyPath && (item.copySource === 'title' ? '已用作品标题保存 TXT' : '文案已保存')].filter(Boolean).join(' · ')}</small>
            <strong>{item.title}</strong>
            {item.copyText && item.copyText !== item.title && <p>{item.copyText}</p>}
            {item.error && <p className="site-error">{item.error}</p>}
            <div className="publisher-pack-actions">
              {item.platform === 'xiaohongshu' && item.status === 'collected' && item.videoPath &&
                <button type="button" className="button button-secondary button-small" disabled={Boolean(busy)}
                  title="抽检已保存的视频，发现小红书水印时尝试从同一笔记另存其他版本" onClick={() => collect(item.id)}>
                  {busy === item.id ? '正在检查…' : '检查无水印版本'}
                </button>}
              {item.status !== 'collected' && <button type="button" className="button button-secondary button-small" disabled={Boolean(busy)}
                onClick={() => collect(item.id)}>{busy === item.id ? '正在重试…' : '重试此条'}</button>}
              {!item.copyPath && (item.copyText || item.description || item.platform === 'douyin') &&
                <button type="button" className="button button-secondary button-small" disabled={Boolean(busy)}
                  onClick={() => saveCopy(item.id)}>{item.copyText || item.description ? '保存文案 TXT' : '保存标题 TXT'}</button>}
              {item.videoPath && <button type="button" className="button button-secondary button-small" title={item.videoPath}
                onClick={() => void window.sydney.revealCollectedVideo(item.id).catch(reportError)}>定位视频文件</button>}
              {item.copyPath && <button type="button" className="button button-secondary button-small" title={item.copyPath}
                onClick={() => void window.sydney.revealCollectedCopy(item.id).catch(reportError)}>定位文案 TXT</button>}
              {item.copyText && <button type="button" className="button button-secondary button-small" onClick={() => copy(item.copyText)}>
                {item.copySource === 'title' ? '复制标题' : '复制文案'}</button>}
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
