import { ipcMain, net, session, shell } from 'electron';
import type { AppContext } from '../app-context';
import type { SiteViewBounds, VideoPlatformConfigInput } from '../shared';
import { VideoCollector } from '../services/video-collector';
import type { VideoPlatformRegistry } from '../services/video-platforms';
import type { VideoPublisherView } from '../services/video-publisher-view';

export function registerVideoCollectorIpc(
  ctx: AppContext, registry: VideoPlatformRegistry, publisher: VideoPublisherView, view: VideoPublisherView
): void {
  const collector = new VideoCollector(ctx.dataDir, registry, view, (url, options, platform) => {
    const config = platform ? registry.get(platform) : null;
    return config ? session.fromPartition(config.partition).fetch(url, options) : net.fetch(url, options);
  });
  const reset = (id: string) => {
    collector.clear(id);
    view.resetPlatform(id);
    publisher.resetPlatform(id);
  };
  ipcMain.handle('video-platform:list', () => registry.views());
  ipcMain.handle('video-platform:save', (_event, input: VideoPlatformConfigInput) => {
    collector.requireIdle();
    const saved = registry.save(input);
    reset(saved.id);
    return saved;
  });
  ipcMain.handle('video-platform:remove', (_event, id: string) => {
    collector.requireIdle();
    registry.remove(id);
    reset(id);
  });
  ipcMain.handle('video-collect:view:state', (_event, platform: string) => view.state(platform));
  ipcMain.handle('video-collect:view:open', (_event, platform: string) => view.show(platform));
  ipcMain.handle('video-collect:view:close', () => view.close());
  ipcMain.handle('video-collect:view:bounds', (_event, bounds: SiteViewBounds | null) => view.setBounds(bounds));
  ipcMain.handle('video-collect:view:go', (_event, platform: string, action: 'back' | 'reload' | 'home') =>
    action === 'home' ? view.navigate(platform, { kind: 'home' }) : view.go(platform, action));
  ipcMain.handle('video-collect:view:source', (_event, platform: string, url: string) => {
    view.show(platform);
    return view.navigate(platform, { kind: 'url', value: url });
  });
  ipcMain.handle('video-collect:search', (_event, platforms: string[], query: string) => collector.search(platforms, query));
  ipcMain.handle('video-collect:anchor', (_event, platforms: string[]) => collector.anchor(platforms));
  ipcMain.handle('video-collect:run', (_event, ids: string[]) =>
    collector.collect(ids, progress => ctx.window()?.webContents.send('video-collect:progress', progress)));
  ipcMain.handle('video-collect:list', () => collector.list());
  ipcMain.handle('video-collect:reveal', (_event, id: string) => shell.showItemInFolder(collector.videoPath(id)));
}
