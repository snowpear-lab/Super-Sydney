export function resolveAssistantTarget(view: string, siteVisible: boolean, protectedWebVisible = false): string {
  if (!view) throw new Error('请先打开应用页面');
  if (protectedWebVisible) throw new Error('当前平台网页有独立的发布或数据操作流程，请使用该模块提供的按钮');
  if (view === 'site' && siteVisible) return 'site';
  if (['richdeep', 'xianyu', 'site16688'].includes(view)) return view;
  return `app:${view}`;
}
