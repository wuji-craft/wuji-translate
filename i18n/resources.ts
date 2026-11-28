import { browser } from 'wxt/browser';
import type EnglishMessages from '../public/_locales/en/messages.json';

export type MessageResource = typeof EnglishMessages;
export type LocaleResources = Record<'en' | 'zh-CN', MessageResource>;

let resourcesTask: Promise<LocaleResources> | undefined;

// 仅在扩展可信页面读取
export function loadLocaleResources(): Promise<LocaleResources> {
  if (import.meta.env.DEV) return readResources();
  resourcesTask ??= readResources().catch(error => {
    resourcesTask = undefined;
    throw error;
  });
  return resourcesTask;
}

function readResources(): Promise<LocaleResources> {
  return Promise.all([
    readResource('/_locales/en/messages.json'),
    readResource('/_locales/zh_CN/messages.json'),
  ]).then(([en, zh]) => ({ en, 'zh-CN': zh }));
}

async function readResource(path: '/_locales/en/messages.json' | '/_locales/zh_CN/messages.json'): Promise<MessageResource> {
  const response = await fetch(browser.runtime.getURL(path), import.meta.env.DEV ? { cache: 'no-store' } : undefined);
  if (!response.ok) throw new Error(`Locale resource unavailable: ${response.status}`);
  return response.json();
}
