import { app, ipcMain, net, shell } from 'electron';
import type { AppContext } from '../app-context';
import type { SiteViewBounds, VideoCollectionItem, VideoCollectionProgress, VideoPlatformConfigInput } from '../shared';
import { videoApiConfig } from './content-support';
import { VideoCollector } from '../services/video-collector';
import { remuxCollectedVideo, resolveFfmpeg } from '../services/video-render';
import { summarizeVideoSearchResults } from '../services/video-topic-summary';
import { hasXhsWatermark } from '../services/xhs-video-watermark';
import type { VideoPlatformRegistry } from '../services/video-platforms';
import type { VideoPublisherView } from '../services/video-publisher-view';

export function registerVideoCollectorIpc(
  ctx: AppContext, registry: VideoPlatformRegistry, publisher: VideoPublisherView, view: VideoPublisherView
): void {
  const collector = new VideoCollector(ctx.dataDir, registry, view, app.getPath('downloads'), remuxCollectedVideo,
    async file => hasXhsWatermark(file, (await resolveFfmpeg()).ffmpeg));
  const changed = () => {
    view.refreshPicker();
    ctx.window()?.webContents.send('video-collect:anchors-changed', collector.selection());
  };
  view.bindPicker(platform => collector.pickerState(platform), (platform, card) => {
    collector.toggle(platform, card);
    changed();
  });
  const reset = (id: string) => {
    collector.clear(id);
    view.resetPlatform(id);
    publisher.resetPlatform(id);
    changed();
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
  const searchPlatforms = async (platforms: string[], query: string, readCurrent = false) => {
    const search = collector.search(platforms, query, readCurrent);
    view.refreshPicker();
    try { return await search; } finally { view.refreshPicker(); }
  };
  ipcMain.handle('video-collect:search', (_event, platforms: string[], query: string) => searchPlatforms(platforms, query));
  ipcMain.handle('video-collect:search:refresh', async (_event, platform: string, query: string) =>
    (await searchPlatforms([platform], query, true))[0]);
  ipcMain.handle('video-collect:topics:summarize', async (_event, ids: string[]) =>
    summarizeVideoSearchResults(
      collector.searchRows(ids),
      videoApiConfig(ctx),
      (input, init) => net.fetch(input as string, init)
    ));
  ipcMain.handle('video-collect:picker', (_event, enabled: boolean) => {
    collector.setPicker(enabled);
    view.refreshPicker();
    return collector.selection();
  });
  ipcMain.handle('video-collect:remove', (_event, ids: string[]) => {
    collector.remove(ids);
    changed();
  });
  const report = (progress: VideoCollectionProgress) => ctx.window()?.webContents.send('video-collect:progress', progress);
  const run = async (task: Promise<VideoCollectionItem[]>) => {
    view.refreshPicker();
    try {
      const items = await task;
      collector.remove(items.filter(item => item.status === 'collected').map(item => item.id));
      return items;
    } finally {
      changed();
    }
  };
  ipcMain.handle('video-collect:run', (_event, ids: string[]) => run(collector.collect(ids, report)));
  ipcMain.handle('video-collect:results:run', (_event, ids: string[]) => run(collector.collect(ids, report, 'results')));
  ipcMain.handle('video-collect:retry', (_event, id: string) => run(collector.retry(id, report)));
  ipcMain.handle('video-collect:list', () => collector.list());
  ipcMain.handle('video-collect:save-copy', (_event, id: string) => {
    const item = collector.saveCopy(id);
    if (item.status === 'collected') collector.remove([id]);
    changed();
    return item;
  });
  ipcMain.handle('video-collect:reveal', (_event, id: string) => shell.showItemInFolder(collector.videoPath(id)));
  ipcMain.handle('video-collect:reveal-copy', (_event, id: string) => shell.showItemInFolder(collector.copyPath(id)));
}
