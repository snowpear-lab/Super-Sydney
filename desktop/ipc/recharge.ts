import { dialog, ipcMain, nativeImage } from 'electron';
import type { AppContext } from '../app-context';
import type { AiRechargeFormDraft, AiRechargeState } from '../shared';
import { createRechargeForm, deleteRechargeForm, deleteRechargeTemplate, listRechargeForms, listRechargeSubmissions, listRechargeTemplates, saveRechargeTemplate, updateRechargeForm, updateRechargeSubmission } from '../services/recharge-api';
import { readRechargeConfig, writeRechargeConfig } from '../services/recharge-config';
import { readRechargeRules, writeRechargeRules } from '../services/recharge-rules';

export function registerRechargeIpc(ctx: AppContext): void {
  ipcMain.handle('recharge:rules:get', () => readRechargeRules(ctx.dataDir));
  ipcMain.handle('recharge:rules:save', (_event, rules: unknown) => writeRechargeRules(ctx.dataDir, rules));
  ipcMain.handle('recharge:announcement:choose-image', async () => {
    const options: Electron.OpenDialogOptions = { properties: ['openFile'], filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] };
    const parent = ctx.window();
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return null;
    const source = nativeImage.createFromPath(result.filePaths[0]);
    if (source.isEmpty()) throw new Error('图片读取失败，请选择 PNG、JPG 或 WebP 图片');
    const size = source.getSize();
    let edge = Math.min(1280, Math.max(size.width, size.height));
    while (edge >= 320) {
      const scale = edge / Math.max(size.width, size.height);
      const resized = scale < 1 ? source.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)), quality: 'best' }) : source;
      for (const quality of [85, 75, 65, 55]) {
        const bytes = resized.toJPEG(quality);
        if (bytes.length <= 90 * 1024) return `data:image/jpeg;base64,${bytes.toString('base64')}`;
      }
      edge = Math.floor(edge * 0.8);
    }
    throw new Error('图片压缩失败，请换一张图片');
  });
  const readState = () => readStateWithConfig(ctx, readRechargeConfig(ctx.dataDir).apiBaseUrl);

  ipcMain.handle('recharge:state', () => readState());
  ipcMain.handle('recharge:config:save', async (_event, input: { apiBaseUrl: string; token?: string }) => {
    const config = writeRechargeConfig(ctx.dataDir, input);
    if (input?.token?.trim()) ctx.rechargeApiTokenStore.save(input.token);
    return readStateWithConfig(ctx, config.apiBaseUrl);
  });
  ipcMain.handle('recharge:form:create', async (_event, input: AiRechargeFormDraft) => {
    const config = readRechargeConfig(ctx.dataDir);
    return createRechargeForm(config.apiBaseUrl, requireToken(ctx), input);
  });
  ipcMain.handle('recharge:form:update', async (_event, slug: string, input: AiRechargeFormDraft) => {
    const config = readRechargeConfig(ctx.dataDir);
    return updateRechargeForm(config.apiBaseUrl, requireToken(ctx), slug, input);
  });
  ipcMain.handle('recharge:form:delete', async (_event, slug: string) => {
    const config = readRechargeConfig(ctx.dataDir);
    await deleteRechargeForm(config.apiBaseUrl, requireToken(ctx), String(slug));
    return readState();
  });
  ipcMain.handle('recharge:form:submissions', async (_event, slug: string) => {
    const config = readRechargeConfig(ctx.dataDir);
    return listRechargeSubmissions(config.apiBaseUrl, requireToken(ctx), String(slug));
  });
  ipcMain.handle('recharge:submission:update', async (_event, slug: string, id: number, answers: Record<string, string>) => {
    const config = readRechargeConfig(ctx.dataDir);
    return updateRechargeSubmission(config.apiBaseUrl, requireToken(ctx), slug, id, answers);
  });
  ipcMain.handle('recharge:template:save', async (_event, input: AiRechargeFormDraft, id?: number) => {
    const config = readRechargeConfig(ctx.dataDir);
    return saveRechargeTemplate(config.apiBaseUrl, requireToken(ctx), input, id);
  });
  ipcMain.handle('recharge:template:delete', async (_event, id: number) => {
    const config = readRechargeConfig(ctx.dataDir);
    return deleteRechargeTemplate(config.apiBaseUrl, requireToken(ctx), id);
  });
}

async function readStateWithConfig(ctx: AppContext, apiBaseUrl: string): Promise<AiRechargeState> {
  const token = ctx.rechargeApiTokenStore.read();
  if (!apiBaseUrl || !token) {
    return {
      config: { apiBaseUrl, tokenConfigured: Boolean(token), tokenMasked: maskToken(token) },
      forms: [],
      templates: [],
      submissions: []
    };
  }
  const [forms, templates] = await Promise.all([
    listRechargeForms(apiBaseUrl, token),
    listRechargeTemplates(apiBaseUrl, token)
  ]);
  const submissions = (await Promise.all(forms.map(form => listRechargeSubmissions(apiBaseUrl, token, form.slug))))
    .flat()
    .sort((left, right) => right.submittedAt.localeCompare(left.submittedAt));
  return { config: { apiBaseUrl, tokenConfigured: true, tokenMasked: maskToken(token) }, forms, templates, submissions };
}

function requireToken(ctx: AppContext): string {
  const config = readRechargeConfig(ctx.dataDir);
  if (!config.apiBaseUrl) throw new Error('请先填写云端地址');
  const token = ctx.rechargeApiTokenStore.read();
  if (!token) throw new Error('请先填写云端管理令牌');
  return token;
}

function maskToken(value: string): string {
  return value ? `••••${value.slice(-4)}` : '';
}
