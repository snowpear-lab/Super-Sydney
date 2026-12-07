import type { BrowserWindow } from 'electron';
import type { DatabaseSync } from 'node:sqlite';
import type { SettingsFile } from './services/app-settings';
import type { IpLibrary } from './services/ip-library';
import type { LastPages } from './services/last-pages';
import type { HeroSmsActivationStore } from './services/hero-sms-activations';
import type { LlmConfig } from './services/llm-json';
import type { ModelPresetStore } from './services/model-presets';
import type { SecretStore } from './services/secret-store';

/**
 * 主进程各模块共享的依赖。启动时在 db、密钥存储都就绪后一次性构造，
 * 再传给各个 register*Ipc 与采集运行时——模块之间不再通过 main.ts 的全局变量互相读写。
 */
export interface AppContext {
  db: DatabaseSync;
  /** Electron userData 目录：数据库、生成的图片素材都在这里。 */
  dataDir: string;
  homeDir: string;
  settings: SettingsFile;
  secretStore: SecretStore;
  /** 红狐（小红书热点数据）API Key，与内容 API 的密钥分文件存。 */
  redfoxKeyStore: SecretStore;
  /** 视频配音（OpenAI 兼容接口）的 key。 */
  videoTtsKeyStore: SecretStore;
  /** HeroSMS 开放 API 的 key，与内容模型、红狐、视频配音分开存储。 */
  heroSmsKeyStore: SecretStore;
  /** AI 代充收集表单云端管理令牌。 */
  rechargeApiTokenStore: SecretStore;
  /** 飞书自定义机器人 Webhook 地址与可选加签密钥。 */
  feishuWebhookStore: SecretStore;
  feishuSecretStore: SecretStore;
  /** HeroSMS 最近购号明细：补全活跃列表里被打码的号码。 */
  heroSmsActivations: HeroSmsActivationStore;
  /** 模型预设（多套内容 / 图片模型配置，在「设置 → 模型」下拉切换）。 */
  modelPresets: ModelPresetStore;
  /** IP 库：全应用共用的 IP 形象（「设置 → IP 形象」），各内容模块选用。 */
  ipLibrary: IpLibrary;
  /** 嵌入网页上次停在哪一页：重启应用后回到那里，而不是站点首页。 */
  lastPages: LastPages;
  /** 密钥优先取系统安全存储，其次环境变量。 */
  llmApiKey(): string;
  llmConfig(): LlmConfig;
  /** 红狐 key：优先系统安全存储，其次环境变量 REDFOX_API_KEY。 */
  redfoxApiKey(): string;
  /** HeroSMS key：优先系统安全存储，其次环境变量 HERO_SMS_API_KEY。 */
  heroSmsApiKey(): string;
  /** 通知渲染进程重新拉取 state:get。 */
  broadcast(): void;
  /** 通知渲染进程 ~/.wewrite 配置变了。 */
  notifyWeWriteChanged(): void;
  /** 通知渲染进程 IP 库变了。 */
  notifyIpChanged(): void;
  /** 通知渲染进程变现模块里那个站点的状态变了（导航、标题、载入失败）。 */
  notifySiteChanged(): void;
  /** 通知渲染进程运营中控的分发计划、粉丝或作品数据变了。 */
  notifyOpsChanged(): void;
  /** 对话框需要父窗口；窗口未创建时为 null。 */
  window(): BrowserWindow | null;
}
