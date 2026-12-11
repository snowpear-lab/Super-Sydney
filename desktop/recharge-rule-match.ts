import type { AiRechargeRule, AiRechargeSubmission } from './shared.ts';

export function matchRechargeRules(rules: AiRechargeRule[], submission: AiRechargeSubmission): AiRechargeRule[] {
  return rules.filter(rule => rule.formSlug === submission.formSlug &&
    (submission.answers[rule.fieldId] ?? '').trim().toLocaleLowerCase() === rule.answer.toLocaleLowerCase());
}
