import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { KeyRound, Database, TextCursorInput, BookA, MessageSquareText, ShieldCheck, TriangleAlert } from '@lucide/vue';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(root, 'website');
const output = path.join(root, 'docs');
const checkOnly = process.argv.includes('--check');
const read = (name) => readFile(path.join(source, name), 'utf8');
const escapeHtml = (value) => value.replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const config = JSON.parse(await read('site.config.json'));
const base = new URL(config.siteUrl);
if (!['https:', 'http:'].includes(base.protocol) || base.search || base.hash || !base.pathname.endsWith('/')) {
  throw new Error('siteUrl 必须是以 / 结尾、不含查询参数和锚点的 HTTP(S) 地址');
}
if (!Array.isArray(config.languages) || config.languages.length === 0) {
  throw new Error('至少需要注册一种语言');
}
const codes = new Set();
const paths = new Set();
for (const language of config.languages) {
  if (!/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(language.code)
      || !/^[a-zA-Z0-9-]+$/.test(language.path)
      || typeof language.label !== 'string' || !language.label.trim()
      || codes.has(language.code) || paths.has(language.path)) {
    throw new Error('语言代码、路径或显示名称无效，或存在重复注册');
  }
  codes.add(language.code);
  paths.add(language.path);
}
const defaultLanguage = config.languages.find(({ code }) => code === config.defaultLanguage);
if (!defaultLanguage) throw new Error('默认语言未注册');

const template = await read('index.template.html');
const privacyTemplate = await read('privacy.template.html');
const keys = [...new Set([...template.matchAll(/\{\{t:(\w+)\}\}/g)].map((match) => match[1]))].sort();
const dictionaries = new Map();
for (const { code } of config.languages) {
  const messages = JSON.parse(await read(`locales/${code}.json`));
  if (JSON.stringify(Object.keys(messages).sort()) !== JSON.stringify(keys)) {
    const missing = keys.filter((key) => !Object.hasOwn(messages, key));
    const extra = Object.keys(messages).filter((key) => !keys.includes(key));
    throw new Error(`${code} 文案键不一致；缺少：${missing.join(', ')}；多余：${extra.join(', ')}`);
  }
  for (const [key, value] of Object.entries(messages)) {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`${code}.${key} 文案不能为空`);
    if (/\{[^{}]+\}/.test(value.replaceAll('{shortcut}', ''))) {
      throw new Error(`${code}.${key} 含不支持的占位符`);
    }
  }
  dictionaries.set(code, messages);
}

// 按需生成静态图标
const featureIcons = { f1: KeyRound, f2: Database, f3: TextCursorInput, f4: BookA, f5: MessageSquareText, f6: ShieldCheck, installWarning: TriangleAlert };
const iconMarkup = Object.fromEntries(await Promise.all(Object.entries(featureIcons).map(async ([key, icon]) => [
  `icon:${key}`,
  await renderToString(createSSRApp({ render: () => h(icon, {
    size: 22, strokeWidth: 1.75, 'aria-hidden': 'true', focusable: 'false',
  }) })),
])));

const languageUrl = ({ path: languagePath }) => new URL(`${languagePath}/`, base).href;
const alternates = config.languages.map((language) =>
  `<link rel="alternate" hreflang="${escapeHtml(language.code)}" href="${escapeHtml(languageUrl(language))}" />`);
alternates.push(`<link rel="alternate" hreflang="x-default" href="${escapeHtml(languageUrl(defaultLanguage))}" />`);
const files = new Map();
function render(language, isHome = false) {
  const messages = dictionaries.get(language.code);
  const prefix = isHome ? './' : '../';
  const languageLinks = config.languages.map((item) =>
    `<a href="${prefix}${item.path}/" lang="${item.code}" hreflang="${item.code}"${item.code === language.code ? ' class="active" aria-current="page"' : ''}>${escapeHtml(item.label)}</a>`).join('\n          ');
  const values = {
    ...iconMarkup,
    language: language.code,
    assetPrefix: prefix,
    languageLinks,
    privacyHref: isHome
      ? 'privacy/'
      : `../privacy/${language.code === defaultLanguage.code ? '' : `${language.path}/`}`,
    seoLinks: [`<link rel="canonical" href="${escapeHtml(languageUrl(language))}" />`, ...alternates].join('\n  '),
  };
  const html = template.replace(/\{\{([^{}]+)\}\}/g, (_, key) => {
    if (key.startsWith('t:')) {
      const value = messages[key.slice(2)];
      if (value === undefined) throw new Error(`未知文案占位符：${key}`);
      // 仅允许受控快捷键
      return escapeHtml(value).replaceAll('{shortcut}', '<span class="kbd">⌥A</span>');
    }
    if (!Object.hasOwn(values, key)) throw new Error(`未知模板占位符：${key}`);
    return values[key];
  });
  return '<!-- 此文件由 scripts/generate-docs.mjs 生成，请修改 website/ 下的源文件 -->\n' + html;
}

async function renderPrivacy(language) {
  const isDefault = language.code === defaultLanguage.code;
  const depthPrefix = isDefault ? '../' : '../../';
  const privacyLanguageLinks = config.languages.map((item) => {
    const href = item.code === language.code
      ? './'
      : isDefault
        ? `./${item.code === defaultLanguage.code ? '' : `${item.path}/`}`
        : item.code === defaultLanguage.code ? '../' : `../${item.path}/`;
    return `<a href="${href}" lang="${item.code}" hreflang="${item.code}"${item.code === language.code ? ' class="active" aria-current="page"' : ''}>${escapeHtml(item.label)}</a>`;
  }).join('\n          ');
  const content = await read(`privacy/${language.code}.html`);
  const canonicalPath = language.code === defaultLanguage.code ? 'privacy/' : `privacy/${language.path}/`;
  const seoLinks = [
    `<link rel="canonical" href="${escapeHtml(new URL(canonicalPath, base).href)}" />`,
    ...config.languages.map((item) => {
      const itemPath = item.code === defaultLanguage.code ? 'privacy/' : `privacy/${item.path}/`;
      return `<link rel="alternate" hreflang="${escapeHtml(item.code)}" href="${escapeHtml(new URL(itemPath, base).href)}" />`;
    }),
    `<link rel="alternate" hreflang="x-default" href="${escapeHtml(new URL('privacy/', base).href)}" />`,
  ].join('\n  ');
  const values = {
    language: language.code,
    assetPrefix: depthPrefix,
    homeHref: isDefault ? '../' : `../../${language.path}/`,
    privacyLanguageLinks,
    policyContent: content,
    seoLinks,
    title: language.code === 'en' ? 'Privacy Policy — Wuji Translate' : '隐私政策 — 无机翻译',
  };
  const html = privacyTemplate.replace(/\{\{([^{}]+)\}\}/g, (_, key) => {
    if (!Object.hasOwn(values, key)) throw new Error(`未知隐私政策模板占位符：${key}`);
    return values[key];
  });
  return '<!-- 此文件由 scripts/generate-docs.mjs 生成，请修改 website/ 下的源文件 -->\n' + html;
}
files.set('index.html', render(defaultLanguage, true));
for (const language of config.languages) files.set(`${language.path}/index.html`, render(language));
for (const language of config.languages) {
  const destination = language.code === defaultLanguage.code ? 'privacy/index.html' : `privacy/${language.path}/index.html`;
  files.set(destination, await renderPrivacy(language));
}
for (const name of ['style.css', 'main.js']) files.set(`assets/${name}`, await read(`assets/${name}`));
files.set('assets/logo.png', await readFile(path.join(root, 'public/icon/128.png')));
files.set('assets/lucide-LICENSE.txt', await readFile(path.join(root, 'node_modules/@lucide/vue/LICENSE')));
files.set('.nojekyll', '');
files.set('sitemap.xml', '<?xml version="1.0" encoding="UTF-8"?>\n'
  + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
  + [...config.languages.map((language) => `  <url><loc>${escapeHtml(languageUrl(language))}</loc></url>`),
    ...config.languages.map((language) => {
      const policyPath = language.code === defaultLanguage.code ? 'privacy/' : `privacy/${language.path}/`;
      return `  <url><loc>${escapeHtml(new URL(policyPath, base).href)}</loc></url>`;
    })].join('\n')
  + '\n</urlset>\n');

// 校验完后再写入
for (const [name, content] of files) {
  const destination = path.join(output, name);
  if (checkOnly) {
    const current = await readFile(destination).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const expected = Buffer.isBuffer(content) ? content : Buffer.from(content);
    if (current === null || !current.equals(expected)) throw new Error(`docs/${name} 未更新，请运行 npm run docs:generate`);
  } else {
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, content);
  }
}
console.log(`${checkOnly ? '检查通过' : '生成完成'}：${config.languages.length} 种语言，${keys.length} 个文案键`);
