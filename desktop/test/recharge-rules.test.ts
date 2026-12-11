import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRechargeRule } from '../services/recharge-rules.ts';
import { matchRechargeRules } from '../recharge-rule-match.ts';

const rule = { id: 'one', formSlug: 'form', siteId: 'site', fieldId: 'product', answer: 'ChatGPT 月付', productName: 'ChatGPT Plus', specification: '1个月', productUrl: 'https://example.com/product' };
const submission = { id: 1, formSlug: 'form', submittedAt: '', answers: { product: ' chatgpt 月付 ' }, fieldLabels: {} };

test('商品规则按表单与字段值精确匹配', () => {
  assert.deepEqual(matchRechargeRules([rule], submission), [rule]);
  assert.deepEqual(matchRechargeRules([rule], { ...submission, answers: { product: 'ChatGPT 年付' } }), []);
  assert.deepEqual(matchRechargeRules([rule], { ...submission, formSlug: 'other' }), []);
});

test('重复匹配保留全部候选以便提示冲突', () => {
  assert.equal(matchRechargeRules([rule, { ...rule, id: 'two' }], submission).length, 2);
});

test('商品规则拒绝非网页链接和缺少匹配条件', () => {
  assert.throws(() => normalizeRechargeRule({ ...rule, productUrl: 'file:///secret' }));
  assert.throws(() => normalizeRechargeRule({ ...rule, answer: '' }));
});
