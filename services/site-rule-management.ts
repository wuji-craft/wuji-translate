import { browser } from 'wxt/browser';
import { parse } from 'tldts';

export const managedRuleKeys = ['autoTranslate', 'selection', 'paragraph'] as const;
export type ManagedRule = typeof managedRuleKeys[number];
export interface ManagedSite {
  host: string;
  autoTranslate: boolean | null;
  selection: boolean | null;
  paragraph: boolean | null;
  disabled: boolean;
}
const prefix = (host: string) => `siteRules:${host}:`;
export function normalizeSite(input: string): string {
  const value = input.trim();
  const url = new URL(value.includes('://') ? value : `https://${value}`);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || /\s/u.test(value) || !url.hostname || url.hostname.includes('*')) throw new Error('invalid');
  return url.hostname.toLowerCase().replace(/\.$/u, '');
}
export async function listManagedSites(): Promise<ManagedSite[]> {
  const data = await browser.storage.local.get(null);
  const sites = new Map<string, ManagedSite>();
  for (const [key, value] of Object.entries(data)) {
    const match = /^siteRules:(.+):(autoTranslate|selection|paragraph|disabled|managed)$/u.exec(key);
    if (!match || typeof value !== 'boolean' || ((match[2] === 'disabled' || match[2] === 'managed') && !value)) continue;
    const host = match[1]!;
    const row = sites.get(host) ?? { host, autoTranslate: null, selection: null, paragraph: null, disabled: false };
    if (match[2] === 'disabled') row.disabled = value;
    else if (managedRuleKeys.includes(match[2] as ManagedRule)) row[match[2] as ManagedRule] = value;
    sites.set(host, row);
  }
  return [...sites.values()].sort((a, b) => a.host.localeCompare(b.host));
}
export function disabledSource(site: ManagedSite, sites: ManagedSite[]): ManagedSite | undefined {
  return sites.filter(parent => parent.disabled && (site.host === parent.host || (!parse(site.host).isIp && site.host.endsWith(`.${parent.host}`))))
    .sort((a, b) => b.host.length - a.host.length)[0];
}
export async function saveManagedSite(site: ManagedSite): Promise<void> {
  const base = prefix(site.host);
  const values: Record<string, boolean> = { [`${base}managed`]: true, [`${base}disabled`]: site.disabled };
  const remove: string[] = [];
  for (const rule of managedRuleKeys) {
    const value = site[rule];
    if (value === null) remove.push(base + rule);
    else values[base + rule] = value;
  }
  await browser.storage.local.set(values);
  if (remove.length) await browser.storage.local.remove(remove);
}
export function removeManagedSite(host: string): Promise<void> {
  return browser.storage.local.remove([...managedRuleKeys, 'disabled', 'managed'].map(key => prefix(host) + key));
}
