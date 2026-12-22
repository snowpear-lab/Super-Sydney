export function isPlatformUrl(config: { hosts: string[] }, value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password &&
      config.hosts.some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

export function douyinVideoId(value: string, base?: string): string {
  try {
    const url = new URL(value, base);
    if (!isPlatformUrl({ hosts: ['douyin.com'] }, url.href)) return '';
    if (/^\/(?:login|passport|signin|sso|auth|captcha|verify|security|sec_verify)(?:\/|$)/i.test(url.pathname)) return '';
    const modal = url.searchParams.get('modal_id')?.match(/^\d{1,20}$/)?.[0];
    const video = url.pathname.match(/^\/video\/(\d{1,20})\/?$/)?.[1];
    return modal && video && modal !== video ? '' : modal || video || '';
  } catch {
    return '';
  }
}

export function workKey(platform: string, value: string, requireId = false): string {
  const url = new URL(value);
  let id = '';
  if (platform === 'douyin') id = url.searchParams.get('modal_id') || url.pathname.match(/^\/video\/([\w-]+)/)?.[1] || '';
  if (platform === 'xiaohongshu') id = url.pathname.match(/^\/(?:explore|search_result(?:_ai)?|discovery\/item|user\/profile\/[\w-]+)\/([\w-]+)\/?$/)?.[1] || '';
  // 境外网络会打开带语言前缀的地址，如 /zh-Hans/video/BV…
  if (platform === 'bilibili') id = url.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]+)?\/)?video\/([\w-]+)/i)?.[1] || '';
  if (id) return JSON.stringify([id, url.searchParams.get('p')]);
  if (requireId) return '';
  for (const key of ['utm_source', 'utm_medium', 'spm_id_from', 'vd_source', 'xsec_source', 'xsec_token']) {
    url.searchParams.delete(key);
  }
  url.pathname = url.pathname.replace(/\/+$/, '');
  url.searchParams.sort();
  return url.href;
}

export function selectionKey(platform: string, url: string, playerKey?: string): string {
  const page = workKey(platform, url);
  return playerKey ? JSON.stringify([page, playerKey]) : page;
}
