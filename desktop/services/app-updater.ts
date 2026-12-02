import type { AppUpdater, ProgressInfo, UpdateInfo } from 'electron-updater';
import type { AppUpdateState } from '../shared.ts';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
};

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : full;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : full;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? full;
  });
}

function htmlToReadableText(raw: string): string {
  if (!/<[a-zA-Z!/][^>]*>/.test(raw)) {
    return raw.replace(/\r\n?/g, '\n').replace(/[<>]/g, '').trim();
  }
  const structured = raw
    .replace(/\r\n?/g, '\n')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi, (_m, inner: string) => {
      const title = inner.replace(/<[^>]+>/g, '').replace(/^【|】$/g, '').trim();
      return title ? `\n【${title}】\n` : '\n';
    })
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => `\n• ${inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()}`)
    .replace(/<\/(p|div|ul|ol|blockquote|section|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  const decoded = decodeHtmlEntities(structured).replace(/[<>]/g, '');
  const lines = decoded
    .split('\n')
    .map(line => line.replace(/[ \t]+$/g, '').trim())
    .map(line => line.replace(/^Full Changelog\s*:\s*/i, '完整变更对比：'));

  const hasDetailedItems = lines.some(line => line && !/^完整变更对比：/.test(line));
  const filtered = hasDetailedItems
    ? lines.filter(line => !/^完整变更对比：/.test(line))
    : lines;

  return filtered
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function formatReleaseNotes(notes: UpdateInfo['releaseNotes']): string {
  if (!notes) return '';
  if (Array.isArray(notes)) {
    return notes
      .map(item => {
        const body = htmlToReadableText(item.note ?? '');
        return body ? `【v${item.version.replace(/^v/i, '')}】\n${body}` : `【v${item.version.replace(/^v/i, '')}】`;
      })
      .join('\n\n')
      .trim();
  }
  return htmlToReadableText(notes);
}

export type UpdateBackend = Pick<AppUpdater, 'autoDownload' | 'autoInstallOnAppQuit' | 'autoRunAppAfterInstall' | 'allowDowngrade' | 'allowPrerelease' | 'disableDifferentialDownload' | 'on' | 'removeListener' | 'checkForUpdates' | 'downloadUpdate' | 'quitAndInstall'>;

export class AppUpdateService {
  private readonly updater: UpdateBackend;
  private readonly broadcast: (state: AppUpdateState) => void;
  private readonly beforeInstall: (() => void) | undefined;
  private state: AppUpdateState;
  private pendingCheck: Promise<AppUpdateState> | null = null;
  private pendingDownload: Promise<AppUpdateState> | null = null;
  private initialTimer: ReturnType<typeof setTimeout> | undefined;
  private interval: ReturnType<typeof setInterval> | undefined;

  constructor(updater: UpdateBackend, options: { currentVersion: string; unsupportedReason?: string; broadcast: (state: AppUpdateState) => void; beforeInstall?: () => void }) {
    this.updater = updater;
    this.broadcast = options.broadcast;
    this.beforeInstall = options.beforeInstall;
    this.state = {
      status: options.unsupportedReason ? 'unsupported' : 'idle',
      supported: !options.unsupportedReason,
      currentVersion: options.currentVersion,
      latestVersion: '', releaseNotes: '', releaseDate: '',
      progress: 0, transferred: 0, total: 0, bytesPerSecond: 0,
      downloaded: false, checkedAt: '', error: options.unsupportedReason ?? ''
    };
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.autoRunAppAfterInstall = true;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.disableDifferentialDownload = true;
    updater.on('update-available', this.available);
    updater.on('update-not-available', this.notAvailable);
    updater.on('download-progress', this.progress);
    updater.on('update-downloaded', this.downloaded);
    updater.on('error', this.failed);
  }

  getState(): AppUpdateState {
    return { ...this.state };
  }

  start(): void {
    if (!this.state.supported || this.initialTimer || this.interval) return;
    this.initialTimer = setTimeout(() => { void this.check(); }, 10_000);
    this.interval = setInterval(() => { void this.check(); }, 4 * 60 * 60_000);
    this.initialTimer.unref?.();
    this.interval.unref?.();
  }

  dispose(): void {
    clearTimeout(this.initialTimer);
    clearInterval(this.interval);
    this.initialTimer = undefined;
    this.interval = undefined;
    this.updater.removeListener('update-available', this.available);
    this.updater.removeListener('update-not-available', this.notAvailable);
    this.updater.removeListener('download-progress', this.progress);
    this.updater.removeListener('update-downloaded', this.downloaded);
    this.updater.removeListener('error', this.failed);
  }

  check(): Promise<AppUpdateState> {
    if (!this.state.supported || this.pendingDownload || this.state.downloaded || this.state.status === 'installing') return Promise.resolve(this.getState());
    if (this.pendingCheck) return this.pendingCheck;
    this.pendingCheck = this.performCheck().finally(() => { this.pendingCheck = null; });
    return this.pendingCheck;
  }

  async download(): Promise<AppUpdateState> {
    if (!this.state.supported || this.state.downloaded || this.state.status === 'installing') return Promise.resolve(this.getState());
    if (this.pendingDownload) return this.pendingDownload;
    if (this.pendingCheck) {
      await this.pendingCheck;
      return this.download();
    }
    if (!this.state.latestVersion) return this.getState();
    this.pendingDownload = this.performDownload().finally(() => { this.pendingDownload = null; });
    return this.pendingDownload;
  }

  install(): AppUpdateState {
    if (!this.state.supported || !this.state.downloaded || this.state.status === 'installing') return this.getState();
    this.patch({ status: 'installing', error: '' });
    try {
      this.beforeInstall?.();
      this.updater.quitAndInstall(true, true);
    } catch (error) {
      this.failed(error);
    }
    return this.getState();
  }

  private async performCheck(): Promise<AppUpdateState> {
    this.patch({ status: 'checking', error: '' });
    try {
      const result = await this.updater.checkForUpdates();
      if (!result) throw new Error('安装包缺少更新配置，请安装支持自动更新的新版安装包。');
      if (result.isUpdateAvailable) this.available(result.updateInfo);
      else this.notAvailable();
    } catch (error) {
      this.failed(error);
    }
    return this.getState();
  }

  private async performDownload(): Promise<AppUpdateState> {
    if (this.state.status === 'error') this.patch({ status: 'available', error: '' });
    this.patch({ status: 'downloading', error: '', progress: 0, transferred: 0, total: 0, bytesPerSecond: 0 });
    try {
      await this.updater.downloadUpdate();
    } catch (error) {
      this.failed(error);
    }
    return this.getState();
  }

  private patch(patch: Partial<AppUpdateState>): void {
    this.state = { ...this.state, ...patch };
    this.broadcast(this.getState());
  }

  private available = (info: UpdateInfo): void => {
    const notes = formatReleaseNotes(info.releaseNotes);
    this.patch({
      status: 'available', latestVersion: info.version, releaseNotes: notes.slice(0, 12_000),
      releaseDate: info.releaseDate ?? '', checkedAt: new Date().toISOString(),
      downloaded: false, progress: 0, transferred: 0, total: 0, bytesPerSecond: 0, error: ''
    });
  };

  private notAvailable = (): void => {
    this.patch({
      status: 'not-available', latestVersion: '', releaseNotes: '', releaseDate: '',
      downloaded: false, progress: 0, transferred: 0, total: 0, bytesPerSecond: 0,
      checkedAt: new Date().toISOString(), error: ''
    });
  };

  private progress = (info: ProgressInfo): void => {
    const finite = (value: number) => Number.isFinite(value) ? Math.max(0, value) : 0;
    this.patch({
      status: 'downloading', progress: Math.min(100, finite(info.percent)),
      transferred: finite(info.transferred), total: finite(info.total), bytesPerSecond: finite(info.bytesPerSecond)
    });
  };

  private downloaded = (info: UpdateInfo): void => {
    this.patch({ status: 'downloaded', downloaded: true, latestVersion: info.version, progress: 100, bytesPerSecond: 0, error: '' });
  };

  private failed = (error: unknown): void => {
    this.patch({ status: 'error', bytesPerSecond: 0, error: (error instanceof Error ? error.message : String(error)).slice(0, 800) });
  };
}
