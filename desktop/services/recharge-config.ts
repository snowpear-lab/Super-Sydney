import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic-file.ts';

export type RechargeConfig = { apiBaseUrl: string };

const CONFIG_FILE = 'ai-recharge.json';

export function readRechargeConfig(dataDir: string): RechargeConfig {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir, CONFIG_FILE), 'utf8').replace(/^\uFEFF/, '')) as { apiBaseUrl?: unknown };
    return { apiBaseUrl: normalizeApiBaseUrl(raw.apiBaseUrl) };
  } catch {
    return { apiBaseUrl: '' };
  }
}

export function writeRechargeConfig(dataDir: string, input: unknown): RechargeConfig {
  const apiBaseUrl = normalizeApiBaseUrl(
    input && typeof input === 'object' ? (input as { apiBaseUrl?: unknown }).apiBaseUrl : ''
  );
  const config = { apiBaseUrl };
  writeFileAtomic(path.join(dataDir, CONFIG_FILE), JSON.stringify(config, null, 2));
  return config;
}

export function normalizeApiBaseUrl(raw: unknown): string {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('云端地址格式不正确，请填写 http 或 https 地址');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('云端地址只支持 http 与 https');
  }
  return parsed.toString().replace(/\/+$/, '');
}
