import { ipcMain, net } from 'electron';
import type { AppContext } from '../app-context';
import type { SiteEntry, SiteViewBounds } from '../shared';
import type { SiteView } from '../services/site-view';
import { RichdeepAutomation } from '../services/richdeep-automation';

/* ── 变现 · 站点模块（AI 代充） ─────────────────────────────────
 * 把现成的第三方站点嵌进窗口，可以有一串，同一时刻显示选中的那个。
 * 站点开在主进程的 WebContentsView 里，渲染进程只报位置、发操作；
 * 登录态留在站点自己的会话分区，智能填写时读取和操作当前页面。
 *
 * 站点状态刻意不进 state:get：它变化频繁（每次导航、每次标题变化），
 * 混进全局状态会让整个界面跟着重拉。
 */
export function registerSiteIpc(ctx: AppContext, siteView: SiteView): void {
  const automation = new RichdeepAutomation(ctx, siteView, (input, init) => net.fetch(input as string, init), undefined, true);
  ipcMain.handle('site:state', () => siteView.state());
  ipcMain.handle('site:save', (_event, sites: SiteEntry[], activateId: string | null = null) => siteView.save(sites, activateId));
  ipcMain.handle('site:activate', (_event, id: string) => { automation.stop(); return siteView.activate(id); });
  ipcMain.handle('site:open', () => siteView.show());
  ipcMain.handle('site:close', () => { automation.stop(); siteView.close(); });
  ipcMain.handle('site:bounds', (_event, bounds: SiteViewBounds | null) => { siteView.setBounds(bounds); });
  ipcMain.handle('site:go', (_event, action: 'back' | 'reload' | 'home') => siteView.go(action));
  ipcMain.handle('site:external', () => { siteView.openExternal(); });
  ipcMain.handle('site:automation:step', (_event, task: unknown, history: unknown) => automation.step(task, history));
  ipcMain.handle('site:automation:stop', () => automation.stop());
  ipcMain.handle('site:product:navigate', (_event, url: unknown) => siteView.navigateProduct(url));
}
