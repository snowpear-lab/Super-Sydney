export function resolveAssistantTarget(view: string, siteVisible: boolean, protectedWebTarget = ''): string {
  if (!view) throw new Error('请先打开应用页面');
  if (view === 'site' && siteVisible) return 'site';
  if (protectedWebTarget) return protectedWebTarget;
  if (['richdeep', 'xianyu', 'site16688'].includes(view)) return view;
  return `app:${view}`;
}
