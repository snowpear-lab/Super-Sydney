import { ipcMain, net } from 'electron';
import type { AppContext } from '../app-context';
import type { EmbeddedSiteKey, SiteViewBounds } from '../shared';
import { EMBEDDED_SITES, EmbeddedView, embeddedSite } from '../services/embedded-view';
import { RichdeepAutomation } from '../services/richdeep-automation';
import { RichdeepAssistantWindow } from '../services/richdeep-assistant-window';

/* ── 变现 · 固定嵌入的站点（闲鱼、16688 …） ───────────────────────
 * 每个站点一个 EmbeddedView，按 key 区分；渲染进程只报位置、发操作。
 * 状态不进 state:get：每次导航、标题变化都会变，变化走 embed:changed（带 key）。
 */
export function registerEmbeddedIpc(ctx: AppContext): { closeAll(): void; dispose(): void } {
  const views = new Map<EmbeddedSiteKey, EmbeddedView>();
  for (const site of Object.values(EMBEDDED_SITES)) views.set(site.key, new EmbeddedView(ctx, site));
  const view = (key: unknown) => views.get(embeddedSite(key).key) as EmbeddedView;
  const automation = new RichdeepAutomation(ctx, view('richdeep'), (input, init) => net.fetch(input as string, init));
  const assistant = new RichdeepAssistantWindow(ctx);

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

  return {
    /** 只从窗口上拿下来，不销毁：页面登录状态和浏览位置都还在，界面重新打开时接着用。 */
    closeAll: () => { for (const item of views.values()) item.close(); assistant.hide(); },
    dispose: () => { for (const item of views.values()) item.dispose(); assistant.dispose(); }
  };
}
