export function pageBarrier(roots: ParentNode[], visible: (element: Element) => boolean): string {
  const has = (selector: string) => roots.some(root => Array.from(root.querySelectorAll(selector)).some(visible));
  const sample = (document.body?.innerText || '').slice(0, 600);
  if (/(^|\.)xiaohongshu\.com$/.test(location.hostname) &&
      (/^\/(?:404|website-login\/error)(?:\/|$)/.test(location.pathname) || /[?&]error_code=/.test(location.search) ||
        /当前笔记暂时无法浏览|笔记已删除/.test(sample))) {
    return '小红书页面暂时无法访问，请在网页中确认后重试';
  }
  if (/\/(captcha|verify|security|sec_verify)(\/|$)/i.test(location.pathname) ||
      has('.captcha-container, #captcha, .red-captcha, [class*="captcha-modal"]') ||
      /滑动验证|请完成安全验证|请完成下方验证|点选验证|安全限制|当前网络存在风险/.test(sample)) {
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

export function matchesSearchQuery(value: string, query: string): boolean | undefined {
  const url = new URL(value);
  const keywords = ['keyword', 'q', 'search_query'].flatMap(key => url.searchParams.getAll(key)).filter(Boolean);
  const path = url.pathname.match(/^\/search\/([^/]+)\/?$/);
  if (path && (!keywords.length || /(^|\.)douyin\.com$/.test(url.hostname))) {
    try { keywords.push(decodeURIComponent(path[1])); } catch { return false; }
  }
  return keywords.length ? keywords.every(keyword => keyword === query) : undefined;
}

export function isVideoSearchPage(platform: string, value: string, query: string) {
  if (!value || !query) return false;
  const { pathname } = new URL(value);
  const listing = platform === 'douyin' ? /^\/search(?:\/|$)/.test(pathname) :
    platform === 'xiaohongshu' && /^\/(?:search_result(?:_ai)?\/?$|search\/)/.test(pathname);
  return listing && matchesSearchQuery(value, query) === true;
}

export function searchRoots(hosts: string[]) {
  const selector = hosts.includes('xiaohongshu.com') || hosts.includes('douyin.com') ? '*' : 'wujie-app';
  const roots: ParentNode[] = [];
  const addRoot = (root: ParentNode) => {
    roots.push(root);
    for (const element of root.querySelectorAll(selector)) {
      if (element.shadowRoot) addRoot(element.shadowRoot);
    }
  };
  addRoot(document);
  return roots;
}

async function submitSearch(
  keyword: string, hosts: string[], checkPage: typeof pageBarrier, getRoots: typeof searchRoots
): Promise<SearchAttempt> {
  const isXiaohongshu = hosts.includes('xiaohongshu.com');
  const allowed = () => location.protocol === 'https:' &&
    hosts.some(host => location.hostname === host || location.hostname.endsWith(`.${host}`));
  if (!allowed()) return { error: '页面已离开平台，请返回首页' };
  const roots = getRoots(hosts);
  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' &&
      !element.closest('[hidden], [inert], [aria-hidden="true"]');
  };
  const barrier = checkPage(roots, visible);
  if (barrier) return { error: barrier };
  const containerSelector = 'form, [role="search"], [data-e2e="searchbar"], .nav-search-form, .search-input-container, .input-box, [class*="search-bar" i], [class*="search-box" i], [class*="searchbar" i], [class*="searchbox" i], [class*="search-container" i], header';
  const fields = roots.flatMap(root => Array.from(root.querySelectorAll<HTMLElement>(
    'input, textarea, [contenteditable="true"], [contenteditable="plaintext-only"]'
  )));
  const candidates = fields.flatMap(field => {
    const isInput = field instanceof HTMLInputElement;
    if (!visible(field) || field.matches(':disabled, [readonly], [aria-disabled="true"]') ||
        (isInput && !['search', 'text'].includes(field.type))) return [];
    const label = ['placeholder', 'aria-label', 'data-placeholder', 'title'].map(key => field.getAttribute(key)).join(' ');
    const hints = [field.id, field.className, field.getAttribute('name'), field.getAttribute('data-e2e')].join(' ');
    if (/评论|私信|密码|手机号|验证码|comment|password|message/i.test(label + ' ' + hints)) return [];
    const xhsSelector = isXiaohongshu && field.matches('[data-testid*="search" i], [class*="search" i] input, [class*="search" i] textarea, [class*="search" i][contenteditable], [role="searchbox"] [contenteditable]');
    const score = field.matches('[type="search"], [role="searchbox"], #search-input, [data-e2e="searchbar-input"], .nav-search-input') ? 7
      : xhsSelector ? 6
      : /搜索|搜一搜|查找|search/i.test(label) ? 5 : /search|\bkeyword\b/i.test(hints) ? 4
      : field.closest('[role="search"], [role="searchbox"], [data-e2e="searchbar"], .nav-search-form') ? 2
      : field.matches('input[name="q"]') && field.closest('form') ? 1 : 0;
    return score ? [{ field, score }] : [];
  });
  const field = candidates.sort((left, right) => right.score - left.score)[0]?.field;
  if (!field) return {};
  field.focus({ preventScroll: true });
  const isInput = field instanceof HTMLInputElement;
  const isTextarea = typeof HTMLTextAreaElement !== 'undefined' && field instanceof HTMLTextAreaElement;
  if (isInput || isTextarea) {
    const prototype = isInput ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, keyword);
  } else {
    field.textContent = keyword;
  }
  field.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: keyword }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 120));
  const blocked = checkPage(roots, visible);
  if (blocked) return { error: blocked };
  const currentValue = isInput || isTextarea ? field.value : field.textContent;
  if (!allowed() || !field.isConnected || !visible(field) || currentValue !== keyword) {
    return { error: '搜索框已变化，请在网页内重新搜索' };
  }
  const form = field.closest('form');
  const container = form || (field.parentElement || field).closest(containerSelector) || field.parentElement;
  const searchButton = '.nav-search-btn, .search-btn, .search-icon, [data-e2e="searchbar-button"], [data-testid*="search-button" i], [class*="search-button" i], [class*="search-icon" i]';
  const buttons = `button, [role="button"], input[type="submit"], [aria-label="搜索"], [title="搜索"], ${searchButton}`;
  const submit = Array.from(container?.querySelectorAll<HTMLElement>(buttons) ?? []).find(button => {
    if (button === field || !visible(button) || button.matches(':disabled, [aria-disabled="true"]') || typeof button.click !== 'function') return false;
    const label = (button.getAttribute('aria-label') || button.title || button.innerText || button.getAttribute('value') || '').trim();
    return /^(搜索|搜一搜|查找|搜|search|submit search)$/i.test(label) ||
      (!label && (button.matches(searchButton) ||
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
        return isXiaohongshu ? {} : { error: '已填入关键词，如未显示结果，请在站内搜索框按回车' };
      }
    }
  }
  return { submitted: true };
}

export function videoSearchScript(keyword: string, hosts: string[]): string {
  return `(${submitSearch.toString()})(${JSON.stringify(keyword)}, ${JSON.stringify(hosts)}, ${pageBarrier.toString()}, ${searchRoots.toString()})`;
}
