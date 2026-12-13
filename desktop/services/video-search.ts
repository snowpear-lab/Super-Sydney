export function pageBarrier(roots: ParentNode[], visible: (element: Element) => boolean): string {
  const has = (selector: string) => roots.some(root => Array.from(root.querySelectorAll(selector)).some(visible));
  const sample = (document.body?.innerText || '').slice(0, 600);
  if (/\/(captcha|verify|security|sec_verify)(\/|$)/i.test(location.pathname) ||
      has('.captcha-container, #captcha, .red-captcha, [class*="captcha-modal"]') ||
      /滑动验证|请完成安全验证|请完成下方验证|点选验证/.test(sample)) {
    return '请先在平台网页中完成验证';
  }
  if (/\/(login|passport|signin|sso|auth)(\/|$)/i.test(location.pathname) ||
      has('.login-modal, .login-container, [class*="login-mask"], [class*="login-dialog"]') ||
      (sample.length < 400 && /扫码登录|请先登录|登录后查看|验证码登录/.test(sample))) {
    return '请先在平台网页中登录';
  }
  return '';
}

export type SearchAttempt = { submitted?: boolean; error?: string };

async function submitSearch(
  keyword: string, hosts: string[], checkPage: typeof pageBarrier
): Promise<SearchAttempt> {
  const allowed = () => location.protocol === 'https:' &&
    hosts.some(host => location.hostname === host || location.hostname.endsWith(`.${host}`));
  if (!allowed()) return { error: '页面已离开平台，请返回首页' };
  const roots: ParentNode[] = [document];
  for (const app of document.querySelectorAll('wujie-app')) if (app.shadowRoot) roots.unshift(app.shadowRoot);
  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' &&
      !element.closest('[hidden], [inert], [aria-hidden="true"]');
  };
  const barrier = checkPage(roots, visible);
  if (barrier) return { error: barrier };
  const containerSelector = 'form, [role="search"], [data-e2e="searchbar"], .nav-search-form, [class*="search-bar" i], [class*="search-box" i], [class*="searchbar" i], [class*="searchbox" i], [class*="search-container" i], header';
  const fields = roots.flatMap(root => Array.from(root.querySelectorAll<HTMLElement>(
    'input, [role="searchbox"][contenteditable="true"], [contenteditable="true"][aria-label], [contenteditable="true"][data-placeholder]'
  )));
  const candidates = fields.flatMap(field => {
    if (!visible(field) || field.matches(':disabled, [readonly], [aria-disabled="true"]') ||
        (field instanceof HTMLInputElement && !['search', 'text'].includes(field.type))) return [];
    const label = ['placeholder', 'aria-label', 'data-placeholder', 'title'].map(key => field.getAttribute(key)).join(' ');
    const hints = [field.id, field.className, field.getAttribute('name'), field.getAttribute('data-e2e')].join(' ');
    if (/评论|私信|密码|手机号|验证码|comment|password|message/i.test(label + ' ' + hints)) return [];
    const score = field.matches('[type="search"], [role="searchbox"], #search-input, [data-e2e="searchbar-input"], .nav-search-input') ? 5
      : /搜索|搜一搜|查找|search/i.test(label) ? 4 : /search|\bkeyword\b/i.test(hints) ? 3
      : field.closest('[role="search"], [data-e2e="searchbar"], .nav-search-form') ? 2
      : field.matches('input[name="q"]') && field.closest('form') ? 1 : 0;
    return score ? [{ field, score }] : [];
  });
  const field = candidates.sort((left, right) => right.score - left.score)[0]?.field;
  if (!field) return {};
  field.focus({ preventScroll: true });
  if (field instanceof HTMLInputElement) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, keyword);
  } else {
    field.textContent = keyword;
  }
  field.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: keyword }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 120));
  const blocked = checkPage(roots, visible);
  if (blocked) return { error: blocked };
  if (!allowed() || !field.isConnected || !visible(field) ||
      (field instanceof HTMLInputElement ? field.value : field.textContent) !== keyword) {
    return { error: '搜索框已变化，请在网页内重新搜索' };
  }
  const form = field.closest('form');
  const container = form || field.closest(containerSelector) || field.parentElement;
  const buttons = 'button, [role="button"], input[type="submit"], .nav-search-btn, .search-btn, .search-icon, [data-e2e="searchbar-button"], [class*="search-button" i]';
  const submit = Array.from(container?.querySelectorAll<HTMLElement>(buttons) ?? []).find(button => {
    if (!visible(button) || button.matches(':disabled, [aria-disabled="true"]') || typeof button.click !== 'function') return false;
    const label = (button.getAttribute('aria-label') || button.title || button.innerText || button.getAttribute('value') || '').trim();
    return /^(搜索|搜一搜|查找|搜|search|submit search)$/i.test(label) ||
      (!label && (button.matches('.nav-search-btn, .search-btn, .search-icon, [data-e2e="searchbar-button"], [class*="search-button" i]') ||
        (button.matches('[type="submit"]') && form && form.contains(button))));
  });
  if (submit) submit.click();
  else if (form && !form.querySelector('input[type="password"], textarea, input[type="file"]') &&
      (form.matches('[role="search"], [action*="search" i], .nav-search-form') ||
        (form.method === 'get' && form.querySelectorAll('input:not([type="hidden"])').length === 1))) {
    form.requestSubmit();
  } else {
    const before = location.href;
    const key = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
    const proceed = field.dispatchEvent(new KeyboardEvent('keydown', key));
    const unhandled = proceed && field.dispatchEvent(new KeyboardEvent('keypress', key));
    const released = field.dispatchEvent(new KeyboardEvent('keyup', key));
    if (unhandled && released && location.href === before) {
      await new Promise(resolve => setTimeout(resolve, 450));
      if (location.href === before && field.isConnected && visible(field)) {
        return { error: '已填入关键词，如未显示结果，请在站内搜索框按回车' };
      }
    }
  }
  return { submitted: true };
}

export function videoSearchScript(keyword: string, hosts: string[]): string {
  return `(${submitSearch.toString()})(${JSON.stringify(keyword)}, ${JSON.stringify(hosts)}, ${pageBarrier.toString()})`;
}
