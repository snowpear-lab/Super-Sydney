import fs from 'node:fs';
import path from 'node:path';
import { dialog, net, session, WebContentsView, type BrowserWindow, type WebContents } from 'electron';
import type { AppContext } from '../app-context';
import type {
  OpsPlatformTask,
  SiteViewBounds,
  VideoCollectionAnchor,
  VideoPickerState,
  VideoPublishItemStatus,
  VideoPlatformId,
  VideoPublisherViewState
} from '../shared';
import { openUrl } from './browser';
import { keepLoginAcrossRestarts } from './session-cookies';
import { clampSiteBounds } from './site-config';
import { checkDraftIdentity, draftBodyHash, draftEditorUrl, isDraftEditor, matchesDraft, type DraftFields } from './video-draft';
import { listXhsAccounts } from './xhs-store';
import { xhsPartitionName, xhsSearchUrl } from './xhs-view';
import { isPlatformUrl, type VideoPublisherConfig, VideoPlatformRegistry } from './video-platforms';
import { isVideoSearchPage, matchesSearchQuery, videoSearchScript, type SearchAttempt } from './video-search';
import { matchesSelectedWork, PLAYER_CDNS, videoDetailScripts, type CollectionPage } from './video-collection-dom';
import { selectionKey, workKey } from './video-work-url';
import { isXPage, xPostUrl } from './x-video';
import type { MediaFetch } from './video-collection-hls';
import { pageMediaFetch } from './video-collection-page';
import { captureMedia, capturedManifests, withNetworkMedia } from './video-network';
import { bindPickerNavigation } from './video-picker-navigation';
import type { VideoSearchPage } from './video-picker-dom';

const PAGE_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 240_000;

function unusableXhsUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return /^\/(?:404|website-login\/error)(?:\/|$)/.test(parsed.pathname) || parsed.searchParams.has('error_code');
  } catch {
    return true;
  }
}

type PlatformView = {
  view: WebContentsView;
  loading: boolean;
  error: string;
  started: boolean;
  navigation: number;
  draftOwner?: number;
};

export type VideoPublisherPageResult = {
  status: 'draft';
  title: string;
  bodyChars: number;
  videoPath: string;
  url: string;
  message: string;
  coverUploaded?: boolean;
};

/**
 * 多平台成片发布窗口。
 *
 * 每个平台有自己的持久化分区和 WebContentsView，登录与浏览位置互不影响。
 * 一次发布任务按平台顺序切换窗口，避免多个网页同时抢占焦点。所有操作都走创作者中心
 * 已渲染的页面控件；不读取账号密码，也不调用站点内部接口。
 */
export class VideoPublisherView {
  private views = new Map<VideoPlatformId, PlatformView>();
  private currentPlatform: VideoPlatformId = 'douyin';
  private bounds: SiteViewBounds | null = null;
  private wanted = false;
  private attachedPlatform: VideoPlatformId | null = null;
  private filling = false;
  private picker?: {
    state: (platform: string) => VideoPickerState | null;
    toggle: (platform: string, card: Partial<VideoCollectionAnchor>) => void;
  };

  constructor(
    private readonly ctx: AppContext,
    private readonly registry: VideoPlatformRegistry,
    private readonly scope: 'video-publish' | 'video-collect' = 'video-publish'
  ) {}

  config(platform: string): VideoPublisherConfig {
    return this.registry.get(platform);
  }

  resetPlatform(platform: string): void {
    const current = this.views.get(platform);
    if (current) {
      if (this.attachedPlatform === platform) this.detach(current.view);
      this.views.delete(platform);
      current.navigation++;
      if (!current.view.webContents.isDestroyed()) current.view.webContents.close();
    }
    this.ctx.lastPages.forget(`${this.scope}:${platform}`);
    if (this.currentPlatform === platform) {
      this.wanted = false;
      this.currentPlatform = 'douyin';
    }
  }

  async search(platform: string, query: string, readCurrent = false): Promise<VideoSearchPage['cards']> {
    const config = this.config(platform);
    const current = this.ensureView(platform);
    const contents = current.view.webContents;
    if (this.attachedPlatform !== platform) {
      current.view.setBounds(this.bounds ?? { x: 0, y: 0, width: 1280, height: 800 });
    }
    const deadline = Date.now() + 18_000;
    const script = videoSearchScript(query, config.hosts);
    const scan = async (phase: 'snapshot' | 'new' | 'all'): Promise<VideoSearchPage> => {
      const code = `window.readVideoSearchPage(${JSON.stringify({ platform, hosts: config.hosts, custom: !config.builtin })}, "${phase}")`;
      const page: VideoSearchPage = await contents.executeJavaScriptInIsolatedWorld(1024, [{ code }]);
      if (page.error) throw new Error(page.error);
      return page;
    };
    if (readCurrent) {
      const url = contents.getURL();
      const ready = () => this.attachedPlatform === platform && !contents.isDestroyed() &&
        !contents.isLoadingMainFrame() && contents.getURL() === url;
      if (!ready() || !isPlatformUrl(config, url) || !isVideoSearchPage(platform, url, query)) {
        throw new Error('请在本次关键词的搜索结果页重新识别');
      }
      const page = await scan('new');
      if (!ready()) throw new Error('网页已切换，请返回搜索页重试');
      return page.cards;
    }
    const waitForResults = async (before: string) => {
      const timeout = Date.now() + 10_000;
      let last = '';
      let firstSeen = 0;
      while (!contents.isDestroyed() && Date.now() < timeout) {
        await wait(350);
        if (current.error) throw new Error(current.error);
        if (contents.isLoadingMainFrame()) continue;
        const url = contents.getURL();
        if (!isPlatformUrl(config, url)) throw new Error('页面已离开平台，请返回首页');
        const matches = matchesSearchQuery(url, query);
        const repeat = url === before && matches;
        const page = await scan(repeat ? 'all' : 'new').catch(error => {
          if (contents.isLoadingMainFrame() || contents.getURL() !== url) return null;
          throw error;
        });
        if (!page || contents.getURL() !== url) continue;
        const oldQuery = (platform === 'douyin' || platform === 'xiaohongshu') && matches === false;
        if (!page.cards.length || oldQuery) {
          last = '';
          firstSeen = 0;
          continue;
        }
        // 瀑布流可能持续追加或调整顺序，保留本次实际读到的卡片。
        const ids = page.cards.map(card => selectionKey(platform, card.url, card.playerKey));
        const key = JSON.stringify([page.documentId, ids.sort()]);
        firstSeen ||= Date.now();
        if (last === key || Date.now() - firstSeen >= 1400 || Date.now() + 350 >= timeout) return page.cards;
        last = key;
      }
      return [];
    };
    let missingSince = 0;
    let triedHome = false;
    const currentUrl = contents.getURL();
    if (!current.started || current.error || (!current.loading && !isPlatformUrl(config, currentUrl))) {
      triedHome = true;
      void this.load(current, config.home);
    }
    while (!contents.isDestroyed() && Date.now() < deadline) {
      if (current.error) throw new Error(current.error);
      if (!contents.isLoadingMainFrame() && isPlatformUrl(config, contents.getURL())) {
        const before = contents.getURL();
        await scan('snapshot');
        const result: SearchAttempt = await contents.executeJavaScriptInIsolatedWorld(1024, [{ code: script }], true)
          .catch(error => {
            if (!contents.isDestroyed() && (contents.isLoadingMainFrame() || contents.getURL() !== before)) return { submitted: true };
            throw error;
          });
        if (result.error) throw new Error(result.error);
        if (config.id === 'xiaohongshu') {
          if (result.submitted) {
            await wait(700);
            if (contents.isDestroyed() || contents.isLoadingMainFrame() || contents.getURL() !== before) return waitForResults(before);
          } else {
            missingSince ||= Date.now();
            if (Date.now() - missingSince < 1500) { await wait(300); continue; }
          }
          await scan('new');
          if (contents.getURL() === before) await this.load(current, xhsSearchUrl(query), true);
          return waitForResults(before);
        }
        if (result.submitted) return waitForResults(before);
        if (!triedHome && before !== config.home && contents.getURL() === before) {
          missingSince ||= Date.now();
          if (Date.now() - missingSince >= 1800) {
            triedHome = true;
            void this.load(current, config.home);
          }
        }
      }
      await wait(350);
    }
    throw new Error('未找到可用的搜索框，请在平台网页中手动搜索');
  }

  bindPicker(state: (platform: string) => VideoPickerState | null,
    toggle: (platform: string, card: Partial<VideoCollectionAnchor>) => void): void {
    this.picker = { state, toggle };
  }

  refreshPicker(platform = this.attachedPlatform): void {
    if (!platform || !this.picker) return;
    const contents = this.liveContents(platform);
    if (!contents || !isPlatformUrl(this.config(platform), contents.getURL())) return;
    contents.send('video-picker:state', platform === this.attachedPlatform ? this.picker.state(platform) : null);
  }

  state(platform: unknown = this.currentPlatform): VideoPublisherViewState {
    const key = this.requirePlatform(platform);
    const current = this.views.get(key);
    const contents = this.liveContents(key);
    return {
      platform: key,
      url: contents?.getURL() ?? '',
      title: contents?.getTitle() ?? '',
      loading: Boolean(current?.loading),
      canGoBack: Boolean(contents?.navigationHistory.canGoBack()),
      visible: this.wanted && this.currentPlatform === key && this.attachedPlatform === key,
      error: current?.error ?? ''
    };
  }

  show(platform: unknown): VideoPublisherViewState {
    const key = this.requirePlatform(platform);
    if (!this.filling) this.currentPlatform = key;
    this.wanted = true;
    this.sync();
    return this.state();
  }

  close(): void {
    this.wanted = false;
    this.sync();
  }

  setBounds(input: unknown): void {
    const win = this.liveWindow();
    if (!win) this.bounds = null;
    else {
      const [width, height] = win.getContentSize();
      this.bounds = clampSiteBounds(input, { width, height });
    }
    this.sync();
  }

  navigate(platform: unknown, target: { kind?: unknown; value?: unknown }): VideoPublisherViewState {
    if (this.filling) throw new Error('请等待当前草稿填写完成');
    const key = this.requireCurrent(platform);
    const config = this.config(key);
    let url = config.home;
    if (target.kind === 'creator') url = config.creator;
    else if (target.kind === 'upload') url = config.upload;
    else if (target.kind === 'url') {
      url = String(target.value ?? '').trim();
      if (!isPlatformUrl(config, url)) throw new Error(`只能在${config.label}窗口里打开该平台的页面`);
    }
    const current = this.ensureView(key);
    current.error = '';
    void this.load(current, url);
    return this.state(key);
  }

  go(platform: unknown, action: 'back' | 'reload'): VideoPublisherViewState {
    if (this.filling) throw new Error('请等待当前草稿填写完成');
    const key = this.requireCurrent(platform);
    const contents = this.liveContents(key);
    if (contents) {
      if (action === 'back' && contents.navigationHistory.canGoBack()) contents.navigationHistory.goBack();
      if (action === 'reload') contents.reload();
    }
    return this.state(key);
  }

  automationContents(platform: unknown = this.currentPlatform): WebContents {
    const key = this.requirePlatform(platform);
    const contents = this.liveContents(key);
    if (!this.wanted || this.attachedPlatform !== key || !contents) {
      throw new Error('请先打开当前视频平台页面并等待加载完成');
    }
    if (!contents.isLoadingMainFrame() && !isPlatformUrl(this.config(key), contents.getURL())) {
      throw new Error(`当前页面不属于${this.config(key).label}，无法继续自动操作`);
    }
    return contents;
  }

  openExternal(platform: unknown): void {
    const key = this.requireCurrent(platform);
    const target = this.liveContents(key)?.getURL() || this.config(key).creator;
    void openUrl(target);
  }

  async fillDraft(
    platform: unknown,
    input: DraftFields & { projectId: number; videoPath: string; coverPath?: string; previous?: OpsPlatformTask },
    report: (status: Extract<VideoPublishItemStatus, 'uploading' | 'filling'>, message: string) => void
  ): Promise<VideoPublisherPageResult> {
    if (this.filling) throw new Error('请等待当前草稿填写完成');
    const key = this.requirePlatform(platform);
    const config = this.config(key);
    if (!config.builtin || this.scope !== 'video-publish') throw new Error('该平台仅支持手动填写草稿');
    const current = this.ensureView(key);
    const contents = current.view.webContents;
    const previous = input.previous;
    const editorUrl = draftEditorUrl(previous?.draft?.url ?? '', config.upload);
    this.filling = true;
    try {
      this.currentPlatform = key;
      current.error = '';
      if (!previous || editorUrl) current.started = true;
      this.sync();
      const readFields = async (): Promise<DraftFields | null> =>
        contents.executeJavaScript(readFieldsScript(config), true);
      if (previous) {
        report('filling', `正在核对${config.label}原草稿…`);
        const hint = `请在下方${config.label}窗口打开原草稿「${previous.filledTitle}」，核对后点「更新此草稿」`;
        let fields = isDraftEditor(contents.getURL(), config.upload) ? await readFields() : null;
        if (!fields && editorUrl && !current.draftOwner) {
          if (draftEditorUrl(contents.getURL(), config.upload) !== editorUrl) await this.load(current, editorUrl, true);
          await this.waitForScript(contents, formReadyScript(config), PAGE_TIMEOUT_MS, hint);
          fields = await readFields();
        }
        if (!checkDraftIdentity(fields, previous, {
          projectId: input.projectId, owner: current.draftOwner, url: contents.getURL(), upload: config.upload
        })) throw new Error(`未能确认原草稿，已停止覆盖。${hint}`);
      } else {
        report('uploading', `正在打开${config.label}发布页…`);
        if (!input.videoPath || !fs.existsSync(input.videoPath) || !fs.statSync(input.videoPath).isFile()) {
          throw new Error('成片文件不存在，请先重新渲染视频');
        }
        await this.load(current, config.upload, true);
        await wait(600);
        if (config.prepareUploadScript) {
          await contents.executeJavaScript(config.prepareUploadScript, true).catch(() => false);
          await wait(500);
        }
        await this.waitForScript(contents, UPLOAD_READY_SCRIPT, PAGE_TIMEOUT_MS,
          `${config.label}上传页没有出现视频上传控件，请先在窗口里完成登录`);
        report('uploading', `已选择成片，正在上传到${config.label}…`);
        await this.setFileInput(contents, path.resolve(input.videoPath), config.fileSelectors);
        await this.waitForScript(contents, formReadyScript(config), UPLOAD_TIMEOUT_MS,
          `${config.label}没有在视频上传后出现标题和描述编辑区，请检查视频是否上传成功`);
      }

      report('filling', `正在${previous ? '更新' : '填写'}${config.label}标题和描述…`);
      for (const field of ['title', 'body'] as const) {
        if (!await contents.executeJavaScript(focusFieldScript(config, field), true)) {
          throw new Error(`没有找到${config.label}${field === 'title' ? '标题输入框' : '描述编辑区'}`);
        }
        if (input[field]) await contents.insertText(input[field]);
        else contents.delete();
      }
      await wait(700);
      const verify = async () => {
        const fields = await readFields();
        if (!fields || !matchesDraft(fields, input.title, draftBodyHash(input.body))) {
          throw new Error(`${config.label}页面的标题或描述与填写内容不一致，请在页面内核对`);
        }
        return fields;
      };
      await verify();
      current.draftOwner = input.projectId;
      let coverUploaded = false;
      if (input.coverPath && fs.existsSync(input.coverPath)) {
        report('filling', `正在为${config.label}更新封面…`);
        coverUploaded = await this.tryUploadCover(contents, path.resolve(input.coverPath));
      }
      await wait(1800);
      const filled = await verify();
      const coverMessage = input.coverPath && !coverUploaded ? '，封面请手动确认' : '';
      return {
        status: 'draft',
        title: filled.title.trim(),
        bodyChars: Array.from(filled.body.trim()).length,
        videoPath: input.videoPath,
        url: contents.getURL(),
        coverUploaded,
        message: `${previous ? '已更新' : '已上传视频并填入'}${config.label}草稿${coverMessage}，请核对页面并确认保存`
      };
    } finally {
      this.filling = false;
    }
  }

  dispose(): void {
    for (const current of this.views.values()) {
      this.detach(current.view);
      try { current.view.webContents.close(); } catch { /* 进程已退出 */ }
    }
    this.views.clear();
    this.attachedPlatform = null;
    this.wanted = false;
    this.bounds = null;
  }

  private liveWindow(): BrowserWindow | null {
    const win = this.ctx.window();
    return win && !win.isDestroyed() ? win : null;
  }

  private liveContents(platform: VideoPlatformId): WebContents | null {
    const contents = this.views.get(platform)?.view.webContents;
    return contents && !contents.isDestroyed() ? contents : null;
  }

  private notify(platform = this.currentPlatform): void {
    this.liveWindow()?.webContents.send(`${this.scope}:view-changed`, platform);
  }

  private detach(view: WebContentsView): void {
    if (this.picker && !view.webContents.isDestroyed()) view.webContents.send('video-picker:state', null);
    const win = this.liveWindow();
    if (win) {
      try { win.contentView.removeChildView(view); } catch { /* 已不在视图树上 */ }
    }
    this.attachedPlatform = null;
  }

  private sync(): void {
    const win = this.liveWindow();
    if (!win) return;
    const before = this.attachedPlatform;
    const previous = before ? this.views.get(before) : undefined;
    if (!this.wanted || !this.bounds) {
      if (previous) this.detach(previous.view);
    } else {
      if (previous && before !== this.currentPlatform) this.detach(previous.view);
      const current = this.ensureView(this.currentPlatform);
      if (!this.attachedPlatform) {
        win.contentView.addChildView(current.view);
        this.attachedPlatform = this.currentPlatform;
      }
      current.view.setBounds(this.bounds);
      if (!current.started) {
        const saved = this.ctx.lastPages.get(`${this.scope}:${this.currentPlatform}`);
        const config = this.config(this.currentPlatform);
        const usableSaved = saved && isPlatformUrl(config, saved) &&
          (config.id !== 'xiaohongshu' || !unusableXhsUrl(saved)) ? saved : config.home;
        void this.load(current, usableSaved);
      }
    }
    if (before !== this.attachedPlatform) {
      this.refreshPicker();
      this.notify();
    }
  }

  private ensureView(platform: VideoPlatformId): PlatformView {
    const existing = this.views.get(platform);
    if (existing && !existing.view.webContents.isDestroyed()) return existing;
    const config = this.config(platform);
    const view = createPublisherView(config, this.scope === 'video-collect');
    const current: PlatformView = { view, loading: false, error: '', started: false, navigation: 0 };
    const changed = () => { if (this.currentPlatform === platform) this.notify(platform); };
    const contents = view.webContents;
    const captureDetail = this.scope === 'video-collect' && (platform === 'douyin' || platform === 'xiaohongshu')
      ? bindPickerNavigation(contents, platform, () => this.attachedPlatform === platform && !!this.picker?.state(platform))
      : undefined;
    if (this.scope === 'video-collect') {
      captureMedia(contents);
      contents.on('dom-ready', () => this.refreshPicker(platform));
      if (platform === 'xiaohongshu') {
        let checking = false;
        contents.ipc.handle('video-picker:check-note', async (event, url: string) => {
          if (checking || event.senderFrame !== contents.mainFrame || this.attachedPlatform !== platform ||
              !this.picker?.state(platform) || !isPlatformUrl(config, contents.getURL()) || typeof url !== 'string' ||
              url.length > 4096 || !isPlatformUrl(config, url) || !workKey(platform, url, true)) return {};
          checking = true;
          try {
            const { ready, script } = videoDetailScripts(platform, true);
            return await this.inspectPage<CollectionPage, CollectionPage>(platform, url, ready, script, 5000,
              async (finalUrl, data) => {
                if (data.barrier) return { barrier: data.barrier };
                return matchesSelectedWork(config, url, finalUrl) ? { noteType: data.noteType } : {};
              });
          } finally {
            checking = false;
          }
        });
      }
      contents.ipc.on('video-picker:toggle', (event, card: Partial<VideoCollectionAnchor>) => {
        if (event.senderFrame !== contents.mainFrame || this.attachedPlatform !== platform ||
            !isPlatformUrl(config, contents.getURL()) || this.liveContents(platform) !== contents) return;
        this.picker?.toggle(platform, card);
      });
    }
    contents.setWindowOpenHandler(({ url }) => {
      if (captureDetail?.(url)) return { action: 'deny' };
      if (isPlatformUrl(config, url)) void this.load(current, url);
      else if (config.builtin && this.scope === 'video-publish' && /^https?:\/\//.test(url)) void openUrl(url);
      return { action: 'deny' };
    });
    contents.on('did-start-loading', () => { current.loading = true; current.error = ''; changed(); });
    contents.on('did-stop-loading', () => { current.loading = false; changed(); });
    contents.on('did-navigate', (_event, url) => {
      current.draftOwner = undefined;
      this.remember(platform, config, url);
      changed();
    });
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) {
        if (this.picker) this.refreshPicker(platform);
        if (!isDraftEditor(url, config.upload)) current.draftOwner = undefined;
        this.remember(platform, config, url);
      }
      changed();
    });
    contents.on('page-title-updated', changed);
    contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      this.ctx.lastPages.forget(`${this.scope}:${platform}`);
      current.loading = false;
      current.error = `页面打不开：${description}（${code}）`;
      changed();
    });
    contents.on('render-process-gone', () => {
      current.loading = false;
      current.error = `${config.label}页面进程已退出，点「刷新」重试`;
      changed();
    });
    this.views.set(platform, current);
    return current;
  }

  private remember(platform: VideoPlatformId, config: VideoPublisherConfig, url: string): void {
    if (!isPlatformUrl(config, url)) return;
    if (platform === 'xiaohongshu' && unusableXhsUrl(url)) {
      this.ctx.lastPages.forget(`${this.scope}:${platform}`);
      return;
    }
    this.ctx.lastPages.set(`${this.scope}:${platform}`, url);
  }

  private async load(current: PlatformView, url: string, required = false): Promise<void> {
    current.started = true;
    current.loading = true;
    current.error = '';
    const navigation = ++current.navigation;
    try {
      if (this.scope === 'video-publish' && this.views.get('xiaohongshu') === current) {
        await this.syncXhsModuleCookiesIfNeeded(current.view.webContents.session);
      }
      if (navigation !== current.navigation) throw new Error('页面已切换');
      await current.view.webContents.loadURL(url);
      if (navigation !== current.navigation) throw new Error('页面已切换');
    } catch (error) {
      if (required) throw error;
      if (isAborted(error) || navigation !== current.navigation) return;
      current.loading = false;
      if (!current.error) current.error = `页面打不开：${error instanceof Error ? error.message : String(error)}`;
      this.notify();
    }
  }

  /**
   * 若视频发布器的小红书分区尚未登录，而小红书模块的第一个账号已扫码登录，
   * 自动同步其 xiaohongshu.com 会话 Cookie，免去同一应用内重复扫码；已有登录态时绝不覆盖。
   */
  private async syncXhsModuleCookiesIfNeeded(targetSession: Electron.Session): Promise<void> {
    try {
      const existing = await targetSession.cookies.get({ domain: 'xiaohongshu.com' });
      if (existing.some(cookie => cookie.name === 'web_session' && cookie.value)) return;
      const accounts = listXhsAccounts(this.ctx.db);
      for (const account of accounts) {
        const srcSession = session.fromPartition(`persist:${xhsPartitionName(account.id)}`);
        const cookies = await srcSession.cookies.get({ domain: 'xiaohongshu.com' });
        if (!cookies.some(cookie => cookie.name === 'web_session' && cookie.value)) continue;
        for (const cookie of cookies) {
          const cleanDomain = (cookie.domain || 'www.xiaohongshu.com').replace(/^\./, '');
          const scheme = cookie.secure ? 'https' : 'http';
          await targetSession.cookies.set({
            url: `${scheme}://${cleanDomain}${cookie.path || '/'}`,
            name: cookie.name,
            value: cookie.value,
            domain: cookie.domain,
            path: cookie.path,
            secure: cookie.secure,
            httpOnly: cookie.httpOnly,
            sameSite: cookie.sameSite,
            expirationDate: cookie.expirationDate
          }).catch(() => undefined);
        }
        await targetSession.cookies.flushStore().catch(() => undefined);
        break;
      }
    } catch { /* 同步失败不影响手动扫码登录 */ }
  }

  private requireCurrent(value: unknown): VideoPlatformId {
    const platform = this.requirePlatform(value);
    if (platform !== this.currentPlatform) throw new Error('发布平台已切换，已取消上一个平台的操作');
    return platform;
  }

  private requirePlatform(value: unknown): VideoPlatformId {
    const platform = String(value ?? '').trim();
    if (!platform || !/^[a-z0-9_-]{1,64}$/i.test(platform)) throw new Error('不支持的视频发布平台');
    this.config(platform);
    return platform;
  }

  private async waitForScript<T>(contents: WebContents, script: string, timeoutMs: number, message: string): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    let lastError = '';
    while (Date.now() < deadline) {
      if (contents.isDestroyed()) throw new Error('发布窗口已关闭');
      try {
        const result = await contents.executeJavaScript(script, true) as T;
        if (result) return result;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      await wait(500);
    }
    throw new Error(`${message}${lastError ? `：${lastError}` : ''}`);
  }

  /** 文件框本身不接收脚本赋值，使用 Chromium 调试协议把本地成片交给页面自己的上传流程。 */
  private async setFileInput(contents: WebContents, file: string, selectors: string[]): Promise<void> {
    const cdp = contents.debugger;
    let attached = false;
    try {
      if (!cdp.isAttached()) {
        cdp.attach('1.3');
        attached = true;
      }
      const document = await cdp.sendCommand('DOM.getDocument', { depth: -1, pierce: true }) as { root: { nodeId: number } };
      let nodeId = 0;
      for (const selector of selectors) {
        const found = await cdp.sendCommand('DOM.querySelector', { nodeId: document.root.nodeId, selector }) as { nodeId: number };
        if (found.nodeId) { nodeId = found.nodeId; break; }
      }
      if (!nodeId) throw new Error('没有找到视频上传控件');
      await cdp.sendCommand('DOM.setFileInputFiles', { nodeId, files: [file] });
    } finally {
      if (attached) {
        try { cdp.detach(); } catch { /* 页面已跳转 */ }
      }
    }
  }

  /**
   * 尝试注入封面图片文件；各平台封面弹层形态经常微调，未定位到图片文件框时不抛错阻断草稿保存。
   */
  private async tryUploadCover(contents: WebContents, coverFile: string): Promise<boolean> {
    const coverSelectors = [
      'input[type="file"][accept*="image"]',
      'input[type="file"][accept*=".jpg"]',
      'input[type="file"][accept*=".png"]',
      'input[type="file"][accept*=".jpeg"]'
    ];
    try {
      await contents.executeJavaScript(clickVisibleTextScript(['设置封面', '修改封面', '上传封面', '更换封面']), true).catch(() => false);
      await wait(600);
      await this.setFileInput(contents, coverFile, coverSelectors);
      await wait(900);
      return await contents.executeJavaScript(clickVisibleTextScript(['完成', '确定', '确认'], true), true);
    } catch {
      return false;
    }
  }

  /**
   * 在对应平台的持久化会话里打开创作者中心页面并只读已渲染的 DOM：
   * 只在用户点击同步/回抓链接按钮时调用，不自动滚屏翻页、不调站点私有接口。
   */
  async inspectCreatorDom<T>(
    platform: VideoPlatformId,
    url: string,
    readyScript: string,
    extractScript: string,
    timeoutMs = 22_000
  ): Promise<{ finalUrl: string; data: T }> {
    return this.inspectPage<T, { finalUrl: string; data: T }>(platform, url, readyScript, extractScript,
      timeoutMs, async (finalUrl, data) => ({ finalUrl, data }));
  }

  async confirmMediaHost(platform: string, host: string): Promise<boolean> {
    const win = this.liveWindow();
    const config = this.config(platform);
    if (!win || config.builtin || this.scope !== 'video-collect') return false;
    const result = await dialog.showMessageBox(win, {
      type: 'question', title: '确认视频来源', message: `允许从 ${host} 下载视频吗？`,
      detail: `“${config.label}”（${new URL(config.home).hostname}）使用了新的媒体域名。仅允许你信任的来源，可在平台管理中移除。`,
      buttons: ['取消', '允许并记住'], defaultId: 0, cancelId: 0, noLink: true
    });
    return result.response === 1;
  }

  async inspectCollection(platform: string, url: string, ready: string, script: string, timeout: number,
    consume: (finalUrl: string, data: CollectionPage, fetchMedia: MediaFetch) => Promise<void>, fresh = false): Promise<void> {
    const post = xPostUrl(url);
    const custom = !this.config(platform).builtin;
    const read = (finalUrl: string, data: CollectionPage, contents: WebContents) => {
      const fetchFromPage = pageMediaFetch(contents, finalUrl);
      const fetchMedia = async (media: string, options: RequestInit) => {
        const pageOnly = post || PLAYER_CDNS.has(platform) || media.startsWith('blob:');
        if (pageOnly) return fetchFromPage(media, options);
        const fetchFromNetwork = () => net.fetch(media, options);
        const usable = (response: Response) => response.ok &&
          !/^(?:text\/html|text\/plain|application\/(?:json|xml)|text\/xml)(?:;|$)/i.test(response.headers.get('content-type') || '');
        if (custom) {
          try {
            const response = await fetchFromNetwork();
            if (usable(response) || response.status === 206) return response;
            await response.body?.cancel();
          } catch {
            options.signal?.throwIfAborted();
          }
          return fetchFromPage(media, options);
        }
        try {
          const response = await fetchFromPage(media, options);
          if (usable(response) || response.status === 206) return response;
          await response.body?.cancel();
        } catch {
          options.signal?.throwIfAborted();
        }
        return fetchFromNetwork();
      };
      // 没有专用播放器规则的网页，用播放器实际加载过的点播清单补充来源。
      const manifests = post || PLAYER_CDNS.has(platform) ? [] : capturedManifests(contents);
      return consume(finalUrl, { ...data, manifests }, fetchMedia);
    };
    const live = custom || platform === 'douyin' || platform === 'xiaohongshu' ? this.liveContents(platform) : null;
    const page = live?.getURL();
    if (live && page && (post ? isXPage(page) : matchesSelectedWork(this.config(platform), url, page))) {
      const data: CollectionPage | null = await live.executeJavaScriptInIsolatedWorld(1025, [{ code: withNetworkMedia(live, script) }]).catch(() => null);
      const hasSource = data?.media?.some(source => source.startsWith('https:') || (custom && source.startsWith('blob:'))) ||
        (platform === 'xiaohongshu' && data?.playerMedia);
      if (data && !live.isDestroyed() && live.getURL() === page &&
          (data.barrier || data.mediaError || ((!fresh || custom) && !data.playerPending && hasSource))) {
        return read(page, data, live);
      }
    }
    return this.inspectPage<CollectionPage, void>(platform, url, ready, script, timeout, read);
  }

  private async inspectPage<T, Result>(
    platform: string, url: string, readyScript: string, extractScript: string, timeoutMs: number,
    consume: (finalUrl: string, data: T, contents: WebContents) => Promise<Result>
  ): Promise<Result> {
    const key = this.requirePlatform(platform);
    const config = this.config(key);
    if (!isPlatformUrl(config, url)) throw new Error(`不允许在${config.label}分区打开非官方域名：${url}`);

    const view = createPublisherView(config);
    view.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
    const contents = view.webContents;
    if (this.scope === 'video-collect') captureMedia(contents);
    contents.setAudioMuted(true);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const read = (code: string, userGesture = false) => this.scope === 'video-collect'
      ? contents.executeJavaScriptInIsolatedWorld(1025, [{ code: withNetworkMedia(contents, code) }])
      : contents.executeJavaScript(code, userGesture);
    const timeout = setTimeout(() => { if (!contents.isDestroyed()) contents.stop(); }, PAGE_TIMEOUT_MS);
    try {
      await contents.loadURL(url);
      clearTimeout(timeout);
      if (!isPlatformUrl(config, contents.getURL())) throw new Error('详情页跳转到了平台以外，已停止读取');
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (contents.isDestroyed()) throw new Error(`${config.label}视图已关闭`);
        try {
          const ready = await read(readyScript, true);
          if (ready) break;
        } catch {}
        await wait(600);
      }
      if (!isPlatformUrl(config, contents.getURL())) throw new Error('页面已离开平台，已停止读取');
      const finalUrl = contents.getURL();
      const data = await read(extractScript) as T;
      if (finalUrl !== contents.getURL()) throw new Error('详情页已切换，请重试');
      return await consume(finalUrl, data, contents);
    } finally {
      clearTimeout(timeout);
      if (!contents.isDestroyed()) contents.close();
    }
  }
}

function createPublisherView(config: VideoPublisherConfig, picker = false): WebContentsView {
  const view = new WebContentsView({
    webPreferences: {
      partition: config.partition,
      ...(picker ? { preload: path.join(__dirname, '../preload/video-picker.js') } : {}),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false
    }
  });
  const contents = view.webContents;
  contents.setBackgroundThrottling(false);
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  contents.session.setPermissionCheckHandler(() => false);
  keepLoginAcrossRestarts(contents.session, () => config.hosts);
  contents.on('will-navigate', (event, url) => { if (!isPlatformUrl(config, url)) event.preventDefault(); });
  contents.on('will-redirect', (event, url, _inPlace, mainFrame) => {
    if (mainFrame && !isPlatformUrl(config, url)) event.preventDefault();
  });
  return view;
}

const UPLOAD_READY_SCRIPT = `(() => Array.from(document.querySelectorAll('input[type="file"]')).some(element => {
  const accept = (element.getAttribute('accept') || '').toLowerCase();
  return !accept || accept.includes('video') || accept.includes('.mp4') || accept.includes('.mov') || accept.includes('.mkv');
}))()`;

const FIELD_HELPERS = `
  const visible = element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  };
  const roots = [document.querySelector('wujie-app')?.shadowRoot, document].filter(Boolean);
  const query = selector => roots.flatMap(root => Array.from(root.querySelectorAll(selector)));
  const findFirst = (selectors) => {
    for (const selector of selectors) {
      try {
        const found = query(selector).find(visible);
        if (found) return found;
      } catch {}
    }
    return null;
  };
  const inputLabel = element => [
    element.getAttribute('placeholder'),
    element.getAttribute('aria-label'),
    element.getAttribute('data-placeholder'),
    element.getAttribute('name')
  ].filter(Boolean).join(' ');
  const textInputs = query('input').filter(element => {
    const type = (element.getAttribute('type') || 'text').toLowerCase();
    return visible(element) && !['file', 'checkbox', 'radio', 'hidden', 'button', 'submit'].includes(type);
  });
  const bodyCandidates = query('textarea, [contenteditable="true"]').filter(visible);
`;

function fieldsLocatorScript(config: VideoPublisherConfig): string {
  return `(() => {
    ${FIELD_HELPERS}
    const titleSelectors = ${JSON.stringify(config.titleSelectors)};
    const bodySelectors = ${JSON.stringify(config.bodySelectors)};
    const title = findFirst(titleSelectors)
      || textInputs.find(element => /标题|作品名称|title/i.test(inputLabel(element)))
      || null;
    const body = findFirst(bodySelectors)
      || bodyCandidates.find(element => element !== title && /描述|简介|正文|说明|desc|body/i.test(inputLabel(element)))
      || bodyCandidates.find(element => element !== title)
      || null;
    return { title, body };
  })()`;
}

function formReadyScript(config: VideoPublisherConfig): string {
  return `(() => {
    const fields = ${fieldsLocatorScript(config)};
    return Boolean(fields.title && fields.body);
  })()`;
}

function focusFieldScript(config: VideoPublisherConfig, field: 'title' | 'body'): string {
  return `(() => {
    const fields = ${fieldsLocatorScript(config)};
    const target = ${JSON.stringify(field)} === 'title' ? fields.title : fields.body;
    if (!target || target.disabled || target.readOnly) return false;
    target.scrollIntoView({ block: 'center' });
    target.focus();
    if (target.getRootNode().activeElement !== target) return false;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      target.select();
    } else {
      const selection = window.getSelection();
      if (!selection) return false;
      const range = document.createRange();
      range.selectNodeContents(target);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    return true;
  })()`;
}

function readFieldsScript(config: VideoPublisherConfig): string {
  return `(() => {
    const fields = ${fieldsLocatorScript(config)};
    if (!fields.title || !fields.body) return null;
    return {
      title: fields.title?.value ?? fields.title?.innerText ?? fields.title?.textContent ?? '',
      body: fields.body?.value ?? fields.body?.innerText ?? fields.body?.textContent ?? ''
    };
  })()`;
}

function clickVisibleTextScript(labels: string[], coverDialog = false): string {
  return `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, '').trim();
    const wanted = ${JSON.stringify(labels.map(label => label.replace(/\s+/g, '')))};
    const visible = element => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const root = ${coverDialog} ? Array.from(document.querySelectorAll('[role="dialog"], [class*="modal"], [class*="dialog"]'))
      .find(element => visible(element) && /封面/.test(element.innerText || '')) : document;
    if (!root) return false;
    const target = Array.from(root.querySelectorAll('button, [role="button"], [role="tab"], .creator-tab'))
      .filter(visible)
      .find(element => wanted.includes(normalize(element.innerText || element.textContent)));
    if (!target) return false;
    target.click();
    return true;
  })()`;
}

function isAborted(error: unknown): boolean {
  const record = error as { code?: unknown; errno?: unknown } | null;
  return record?.code === 'ERR_ABORTED' || record?.errno === -3;
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
