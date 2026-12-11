import fs from 'node:fs';
import path from 'node:path';
import type { AiRechargeRule } from '../shared.ts';
import { writeFileAtomic } from './atomic-file.ts';

export function readRechargeRules(dataDir: string): AiRechargeRule[] {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(path.join(dataDir, 'ai-recharge-rules.json'), 'utf8'));
    return Array.isArray(value) ? value.map(normalizeRechargeRule) : [];
  } catch {
    return [];
  }
}

export function normalizeRechargeRule(value: unknown): AiRechargeRule {
  if (!value || typeof value !== 'object') throw new Error('商品规则格式不正确');
  const rule = value as Partial<AiRechargeRule>;
  const id = String(rule.id ?? '').trim();
  const formSlug = String(rule.formSlug ?? '').trim();
  const siteId = String(rule.siteId ?? '').trim();
  const fieldId = String(rule.fieldId ?? '').trim();
  const answer = String(rule.answer ?? '').trim();
  const productName = String(rule.productName ?? '').trim();
  const specification = String(rule.specification ?? '').trim();
  const productUrl = String(rule.productUrl ?? '').trim();
  if (![id, formSlug, siteId, fieldId, answer, productName, productUrl].every(Boolean)) throw new Error('请填写完整的商品规则');
  let url: URL;
  try { url = new URL(productUrl); } catch { throw new Error('商品链接格式不正确'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('商品链接仅支持 HTTP 或 HTTPS');
  return { id, formSlug, siteId, fieldId, answer, productName, specification, productUrl: url.toString() };
}

export function writeRechargeRules(dataDir: string, input: unknown): AiRechargeRule[] {
  if (!Array.isArray(input) || input.length > 200) throw new Error('商品规则格式不正确');
  const rules = input.map(normalizeRechargeRule);
  if (new Set(rules.map(rule => rule.id)).size !== rules.length) throw new Error('商品规则标识重复');
  writeFileAtomic(path.join(dataDir, 'ai-recharge-rules.json'), JSON.stringify(rules, null, 2));
  return rules;
}

