import { ipcMain, net } from 'electron';
import type { AppContext } from '../app-context';
import type { EmbeddedSiteKey, SiteViewBounds } from '../shared';
import { EMBEDDED_SITES, EmbeddedView, embeddedSite } from '../services/embedded-view';
import { RichdeepAutomation } from '../services/richdeep-automation';
import { RichdeepAssistantWindow } from '../services/richdeep-assistant-window';
import type { SiteView } from '../services/site-view';
import { resolveAssistantTarget } from '../services/assistant-target';
import type { XhsView } from '../services/xhs-view';
import type { VideoPublisherView } from '../services/video-publisher-view';

/* ── 变现 · 固定嵌入的站点（闲鱼、16688 …） ───────────────────────
 * 每个站点一个 EmbeddedView，按 key 区分；渲染进程只报位置、发操作。
 * 状态不进 state:get：每次导航、标题变化都会变，变化走 embed:changed（带 key）。
 */
export function registerEmbeddedIpc(ctx: AppContext, siteView: SiteView, xhsView: XhsView, ...videoViews: VideoPublisherView[]): { closeAll(): void; dispose(): void } {
  const views = new Map<EmbeddedSiteKey, EmbeddedView>();
  for (const site of Object.values(EMBEDDED_SITES)) views.set(site.key, new EmbeddedView(ctx, site));
  const view = (key: unknown) => views.get(embeddedSite(key).key) as EmbeddedView;
  const automation = new RichdeepAutomation(ctx, view('richdeep'), (input, init) => net.fetch(input as string, init));
  const assistant = new RichdeepAssistantWindow(ctx);
  let activeView = '';
  let runningTarget = '';
  const globalAutomations = new Map<string, RichdeepAutomation>();
  const stopGlobal = () => { for (const item of globalAutomations.values()) item.stop(); runningTarget = ''; };
  const target = () => resolveAssistantTarget(activeView, siteView.state().visible,
    activeView === 'wewrite' && view('wechatMp').state().visible ? 'wechatMp' :
      activeView === 'xiaohongshu' && xhsView.state().visible ? 'xhs' :
        activeView === 'video' && videoViews[0]?.state().visible ? 'video-publish' :
          activeView === 'video' && videoViews[1]?.state().visible ? 'video-collect' : '');
  const getAutomation = (key: string) => {
    let instance = globalAutomations.get(key);
    if (!instance) {
      const source = key === 'site' ? siteView : key === 'xhs' ? xhsView : key === 'video-publish' ? videoViews[0] : key === 'video-collect' ? videoViews[1] : key.startsWith('app:')
        ? { automationContents: () => {
          if (target() !== key) throw new Error('页面已切换，请重新开始');
          const win = ctx.window();
          if (!win || win.isDestroyed()) throw new Error('主窗口已关闭');
          return win.webContents;
        } }
        : view(key);
      instance = new RichdeepAutomation(ctx, source, (input, init) => net.fetch(input as string, init));
      globalAutomations.set(key, instance);
    }
    return instance;
  };

  ipcMain.handle('embed:state', (_event, key: EmbeddedSiteKey) => view(key).state());
  ipcMain.handle('embed:open', (_event, key: EmbeddedSiteKey) => view(key).show());
  ipcMain.handle('embed:close', (_event, key: EmbeddedSiteKey) => { view(key).close(); });
  ipcMain.handle('embed:bounds', (_event, key: EmbeddedSiteKey, bounds: SiteViewBounds | null) => { view(key).setBounds(bounds); });
  ipcMain.handle('embed:go', (_event, key: EmbeddedSiteKey, action: 'back' | 'reload' | 'home') => view(key).go(action === 'back' || action === 'home' ? action : 'reload'));
  ipcMain.handle('embed:external', (_event, key: EmbeddedSiteKey) => { view(key).openExternal(); });
  ipcMain.handle('richdeep:step', (_event, task: unknown, history: unknown) => automation.step(task, history));
  ipcMain.handle('richdeep:stop', () => automation.stop());
  ipcMain.handle('richdeep:assistant:show', () => assistant.show());
  ipcMain.handle('richdeep:assistant:hide', () => assistant.hide());
  ipcMain.handle('richdeep:assistant:toggle', () => assistant.toggle());
  ipcMain.handle('richdeep:assistant:drag', (_event, phase: 'start' | 'move' | 'end') => assistant.drag(phase));
  ipcMain.handle('assistant:view', (_event, next: unknown) => {
    if (typeof next !== 'string' || !['today', 'review', 'evolve', 'links', 'wewrite', 'video', 'xiaohongshu', 'ops', 'xianyu', 'site16688', 'heroSms', 'site', 'richdeep', 'settings'].includes(next)) throw new Error('未知页面');
    if (next !== activeView) { stopGlobal(); activeView = next; }
  });
  ipcMain.handle('assistant:context', () => {
    try {
      const key = target();
      const labels: Record<string, string> = { today: '今日工作', review: '待确认', evolve: '自我进化', links: '链接收藏', wewrite: '公众号', video: '视频工作台', xiaohongshu: '小红书', ops: '运营中控', xianyu: '闲鱼', site16688: '16688', heroSms: '接码', site: 'AI 代充', richdeep: 'RichDeep', settings: '设置' };
      return key === 'site' ? 'AI 代充站点' : key === 'xhs' ? '小红书页面' : key === 'video-publish' ? '视频分发页面' : key === 'video-collect' ? '视频采集页面' : key.startsWith('app:') ? `${labels[activeView] || '应用'}页面` : embeddedSite(key).label;
    } catch { return '当前模块暂不支持自动操作'; }
  });
  ipcMain.handle('assistant:step', async (_event, task: unknown, history: unknown) => {
    const key = target();
    if (Array.isArray(history) && history.length === 0) runningTarget = key;
    if (runningTarget !== key) { stopGlobal(); return { done: true, message: '页面已切换，请重新开始' }; }
    const result = await getAutomation(key).step(task, history);
    if (result.done) runningTarget = '';
    return result;
  });
  ipcMain.handle('assistant:stop', () => stopGlobal());

  return {
    /** 只从窗口上拿下来，不销毁：页面登录状态和浏览位置都还在，界面重新打开时接着用。 */
    closeAll: () => { for (const item of views.values()) item.close(); assistant.hide(); },
    dispose: () => { for (const item of views.values()) item.dispose(); assistant.dispose(); }
  };
}
