/**
 * 已知受限页面
 */
export function isSupportedPageUrl(url: URL): boolean {
  if (!['http:', 'https:'].includes(url.protocol)) return false;
  if (['chromewebstore.google.com', 'addons.mozilla.org'].includes(url.hostname)) {
    return false;
  }
  if (url.hostname === 'microsoftedge.microsoft.com' && /^\/addons(?:\/|$)/u.test(url.pathname)) return false;
  // 旧版商店地址
  return !(url.hostname === 'chrome.google.com' && /^\/webstore(?:\/|$)/u.test(url.pathname));
}
