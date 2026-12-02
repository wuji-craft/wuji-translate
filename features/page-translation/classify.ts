// 全文翻译 - 区域分类
import siteRulesConfig from './site-rules.json';
import { isDisplayMode } from '@/shared/settings.types';
import { contentExclusionRules, createVisibilityCheck, isInlineOrnament, isVisibleContentStyle, readonlyContentSelector } from './content-policy';

interface SitePageRule {
  includeSelectors: readonly string[];
  displayMode?: string;
}

interface SiteDomRule {
  navigationSelectors?: readonly string[];
  paragraphSelectors?: readonly string[];
  exclude?: readonly string[];
  page?: SitePageRule;
}

interface SiteDomRuleGroup extends SiteDomRule {
  domains?: readonly string[];
  hosts?: Readonly<Record<string, SiteDomRule | undefined>>;
}

const siteDomRules: readonly SiteDomRuleGroup[] = siteRulesConfig;

const navigationSelector = 'nav, [role="navigation"], [role="menu"], [role="menubar"]';
const semanticControlSelector = 'button, [role="button"], [role="menuitem"], [role="tab"]';
const interactiveControlSelector = `${semanticControlSelector}, a[href], [tabindex]`;
const buttonClassSelector = ':is(a, div, span, [tabindex])[class*="button" i]';
const headingSelector = 'h1, h2, h3, h4, h5, h6';
const articleSelector = 'article, main, [role="main"]';
const siteRegionSelector = 'header, footer, aside, [role="banner"], [role="contentinfo"], [role="complementary"]';
const mainContentSelector = `${articleSelector}, [role="article"]`;
const sectionContentSelector = `${mainContentSelector}, section, [role="region"]`;
const headerBoundarySelector = 'aside, form, dialog, footer, [role="feed"], [role="listbox"], [role="grid"]';

const pageHeaderSelector = 'header, [role="banner"], #navbar, #site-header';
const pageFooterSelector = 'footer, [role="contentinfo"]';
const navigationGroupBlockerSelector = `${navigationSelector}, ${articleSelector}, form, input, textarea, select, button`;

export type ScopeKind = 'navigation' | 'excluded';

// 复用导航结果，仅筛选概览文字
export function isOverviewText(element: Element, isNavigation: (element: Element) => boolean): boolean {
  if (isNavigation(element) || findPageHeading(element)) return true;

  const region = element.closest(siteRegionSelector);
  return region !== null && !element.closest(mainContentSelector)
    && !region.parentElement?.closest(sectionContentSelector);
}

export function findPageHeading(element: Element): Element | null {
  return element.closest(headingSelector);
}

interface ScopeRegion {
  element: Element;
  kind: ScopeKind;
}

const domExclusionRules = contentExclusionRules;
const domExclusionSelector = domExclusionRules.join(', ');

function readVisibleText(
  element: Element,
  isVisible?: (element: Element) => boolean,
  exclusionSelector = domExclusionSelector,
): string {
  if (element.matches(exclusionSelector) || (isVisible && !isVisible(element))) return '';
  let text = '';
  for (const child of element.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? '';
    if (child.nodeType === Node.ELEMENT_NODE) text += readVisibleText(child as Element, isVisible, exclusionSelector);
  }
  return text;
}

interface NavigationLink {
  element: Element;
  label: string;
  url: URL;
}

function navigationTextLength(text: string): number {
  return text.replace(/[^\p{L}\p{M}\p{N}]/gu, '').length;
}

function readNavigationLinks(
  links: NodeListOf<Element> | readonly Element[],
  isVisible: (element: Element) => boolean,
  { allowEmail = false, exclusionSelector = domExclusionSelector, readLabel = (link: Element) => link.textContent ?? '' } = {},
) {
  if (links.length < 3 || links.length > 12) return undefined;

  const destinations = new Set<string>();
  const entries: NavigationLink[] = [];
  for (const link of links) {
    const label = readLabel(link).trim();
    const href = link.getAttribute('href')?.trim() ?? '';
    if (!label || label.length > 40 || !/\p{L}/u.test(label)
      || !href || href.startsWith('#') || link.matches('[download], [role="button"]')
      || link.closest(exclusionSelector) || !isVisible(link)) return undefined;
    try {
      const url = new URL(href, link.ownerDocument.baseURI);
      const supported = ['https:', 'http:'].includes(url.protocol)
        || (allowEmail && url.protocol === 'mailto:' && !!url.pathname);
      if (!supported || destinations.has(url.href)) return undefined;
      destinations.add(url.href);
      entries.push({ element: link, label, url });
    } catch {
      return undefined;
    }
  }
  return entries;
}

function findPageHeaderNavigation(
  document: Document, isVisible: (element: Element) => boolean, exclusionSelector: string,
): Set<Element> {
  const groups = new Set<Element>();
  const blockerSelector = `${exclusionSelector}, ${navigationSelector}, ${headerBoundarySelector}`;
  const visibleText = (element: Element) => readVisibleText(element, isVisible, exclusionSelector);
  for (const header of document.querySelectorAll(pageHeaderSelector)) {
    if (header.closest(`${articleSelector}, ${blockerSelector}`)
      || header.parentElement?.closest(pageHeaderSelector) || !isVisible(header)) continue;

    const candidates = [header, ...header.querySelectorAll('div, ul, ol')].reverse();
    for (const group of candidates) {
      if (group.closest(blockerSelector)
        || group.querySelector(navigationGroupBlockerSelector)
        || [...groups].some(accepted => group.contains(accepted))) continue;

      const visibleLinks = Array.from(group.querySelectorAll('a[href]')).filter(link =>
        !link.closest(exclusionSelector) && isVisible(link));
      const links = readNavigationLinks(visibleLinks, isVisible, { exclusionSelector, readLabel: visibleText });
      if (!links) continue;
      const linkCharacters = links.reduce((length, { label }) => length + navigationTextLength(label), 0);
      const groupLength = navigationTextLength(visibleText(group));
      if (linkCharacters >= groupLength * 0.8) groups.add(group);
    }
  }
  return groups;
}

const entryGroupSelector = `div, section, ul, ol, aside, ${pageFooterSelector}`;
const entryHeadingSelector = `${headingSelector}, [role="heading"]`;

function hasNavigationName(element: Element): boolean {
  return [element.id, ...element.classList].some(name => {
    const normalized = name.replace(/([a-z\d])([A-Z])/gu, '$1-$2').replace(/_/gu, '-').toLowerCase();
    return /^(?:nav|navbar|navigation|site-header|site-footer|page-header|page-footer|footer)(?:-|$)/u.test(normalized)
      || normalized === 'menu';
  });
}

function isRepeatedEntryGroup(group: Element, links: readonly NavigationLink[], title: Element | undefined): boolean {
  const linkedHeadings = links.filter(({ element }) => {
    const heading = element.closest(entryHeadingSelector);
    return element.querySelector(entryHeadingSelector) || (heading !== group && group.contains(heading));
  });
  const entries = links.filter(link => link !== linkedHeadings[0]);

  // 图文入口需要栏目标题，避免把商品列表整组圈入
  const hasHeading = title?.matches(entryHeadingSelector) ? linkedHeadings.length === 0 : linkedHeadings.length === 1;
  if (hasHeading && entries.length >= 3
    && entries.every(({ element, label }) => element.querySelector('img, picture')
      && !element.querySelector('p, [itemprop="price"]')
      && !/\p{Sc}\s*\d|\d\s*%/u.test(label))) return true;

  // 无标题的纯文字组需要并列链接和独立分隔符
  return links.every(({ element }) => element.parentElement === group)
    && new Set(links.map(({ url }) => url.origin + url.pathname)).size > 1
    && Array.from(group.childNodes).some(node => node.nodeType === Node.TEXT_NODE && /[|｜·•]/u.test(node.textContent ?? ''));
}

function findLinkEntryGroups(
  root: Document | Element,
  isVisible: (element: Element) => boolean,
  exclusionSelector: string,
  knownNavigation: ReadonlySet<Element>,
): Element[] {
  const groups = new Map<Element, number>();
  const visibleText = (element: Element) => readVisibleText(element, isVisible, exclusionSelector);
  const candidates = new Map<Element, Element[]>();

  // 从链接向上索引，避免反复扫描整页容器
  for (const link of root.querySelectorAll('a[href]')) {
    if (link.closest(exclusionSelector) || !isVisible(link)) continue;
    for (let group = link.parentElement?.closest(entryGroupSelector); group && root.contains(group);
      group = group.parentElement?.closest(entryGroupSelector)) {
      const links = candidates.get(group);
      if (links && links.length > 12) break;
      if (links) links.push(link);
      else candidates.set(group, [link]);
    }
  }

  const containers = Array.from(root.querySelectorAll(entryGroupSelector));
  if (root instanceof Element && root.matches(entryGroupSelector)) containers.unshift(root);
  const namedRoots = new Set(containers.filter(hasNavigationName));
  for (const group of containers.reverse()) {
    const entries = candidates.get(group);
    if (!entries || entries.length < 3 || entries.length > 12
      || entries.some(link => findAncestorIn(link, knownNavigation))
      || group.querySelector(navigationGroupBlockerSelector)) continue;

    // 命名只提供线索，分组与位置无关
    const hasNavigationHint = !!(findAncestorIn(group, namedRoots) || group.closest(pageFooterSelector));
    if (!hasNavigationHint && entries.length < 4) continue;
    const links = readNavigationLinks(entries, isVisible, { exclusionSelector, readLabel: visibleText });
    if (!links) continue;
    const linkCharacters = links.reduce((length, { label }) => length + navigationTextLength(label), 0);
    const totalCharacters = navigationTextLength(visibleText(group));
    const extraCharacters = totalCharacters - linkCharacters;
    if (extraCharacters < 0 || extraCharacters > 40
      || (!hasNavigationHint && linkCharacters < totalCharacters * 0.7)) continue;

    let title: Element | undefined;
    if (extraCharacters) {
      title = Array.from(group.children).find(child => navigationTextLength(visibleText(child)) > 0);
      const label = title ? visibleText(title).trim() : '';
      if (!title || !title.matches(`${entryHeadingSelector}, div, p, span, strong, b`)
        || title.querySelector('a, small') || /©|[.!?。！？]$/u.test(label)
        || label.length > 40 || !/\p{L}/u.test(label) || navigationTextLength(label) !== extraCharacters) continue;
    }

    if (!hasNavigationHint && !isRepeatedEntryGroup(group, links, title)) continue;
    const nested = [...groups.keys()].filter(accepted => group.contains(accepted));
    if (nested.length) {
      const [inner] = nested;
      if (!extraCharacters || !inner || nested.length > 1) continue;
      const innerLinkCount = groups.get(inner)!;
      // 局部导航允许一个附属链接
      const hasTrailingLink = root instanceof Element && hasNavigationHint && links.length === innerLinkCount + 1
        && !inner.contains(links.at(-1)!.element);
      if (innerLinkCount !== links.length && !hasTrailingLink) continue;
      groups.delete(inner);
    }
    groups.set(group, links.length);
  }
  return [...groups.keys()];
}

function findLayoutTableNavigation(document: Document, isVisible: (element: Element) => boolean): Element[] {
  if (!document.body) return [];
  let wrapper: Element = document.body;
  for (;;) {
    const children = Array.from(wrapper.children).filter(element =>
      !element.matches(domExclusionSelector) && isVisible(element)
      && document.defaultView?.getComputedStyle(element).position !== 'fixed');
    const [child] = children;
    if (!child || children.length !== 1) return [];
    wrapper = child;
    if (!wrapper.matches('div, center')) break;
  }
  const table = wrapper;
  if (!table.matches('table') || table.matches('[role="table"], [role="grid"], [role="treegrid"]')
    || table.querySelector(':scope > caption, :scope > thead, :scope > colgroup')) return [];

  const rows = Array.from(table.querySelectorAll(':scope > tr, :scope > :is(tbody, tfoot) > tr'))
    .filter(row => row.children.length && !row.matches(domExclusionSelector) && isVisible(row));
  if (rows.length < 3 || rows.some(row => row.children.length !== 1
    || !row.firstElementChild?.matches('td:not([headers]):not([scope])'))
    || !rows.slice(1, -1).some(row => row.querySelector(`table, ${articleSelector}`))) return [];

  const groups: Element[] = [];
  const countCharacters = (text: string) => text.replace(/[\s\u200B|｜·•]/gu, '').length;
  const semanticRegions = `${pageHeaderSelector}, ${pageFooterSelector}, ${navigationSelector}`;
  for (const row of [rows[0]!, rows.at(-1)!]) {
    for (const group of Array.from(row.querySelectorAll('span, div, p, ul, ol, center')).reverse()) {
      if (group.closest(`${semanticRegions}, ${domExclusionSelector}`)
        || group.querySelector(`${semanticRegions}, ${navigationGroupBlockerSelector}, table`)
        || groups.some(accepted => group.contains(accepted))) continue;

      const links = readNavigationLinks(group.querySelectorAll('a[href]'), isVisible, {
        allowEmail: true,
        exclusionSelector: `${domExclusionSelector}, [aria-hidden="true"]`,
      });
      if (!links) continue;
      const webLinks = links.filter(({ url }) => url.protocol !== 'mailto:');
      const paths = new Set(webLinks.map(({ url }) => url.origin + url.pathname));
      const linkCharacters = links.reduce((length, { label }) => length + countCharacters(label), 0);
      if (webLinks.length >= 3 && paths.size > 1 && linkCharacters === countCharacters(group.textContent ?? '')) {
        groups.push(group);
      }
    }
  }
  return groups;
}

function findAncestorIn(element: Element | null, roots: ReadonlySet<Element>): Element | undefined {
  for (let node = element; node; node = node.parentElement) {
    if (roots.has(node)) return node;
  }
  return undefined;
}

function findControlRoots(root: Document | Element, canInclude: (element: Element) => boolean): Set<Element> {
  const eligible = (element: Element) => canInclude(element) && !isInlineOrnament(element);
  const roots = new Set([...root.querySelectorAll(semanticControlSelector)].filter(eligible));
  const classOnlyRoots = new Set<Element>();
  const styledControls = [...root.querySelectorAll(buttonClassSelector)];
  if (root instanceof Element && root.matches(semanticControlSelector) && eligible(root)) roots.add(root);
  if (root instanceof Element && root.matches(buttonClassSelector)) styledControls.unshift(root);

  for (const element of styledControls) {
    if (!eligible(element)) continue;
    const control = element.closest(semanticControlSelector) ?? element.closest(interactiveControlSelector);
    if (control && root.contains(control)) {
      if (eligible(control)) roots.add(control);
      continue;
    }

    const children = [...element.querySelectorAll(interactiveControlSelector)].filter(eligible);
    if (children.length === 1) roots.add(children[0]!);
    if (children.length === 0) classOnlyRoots.add(element);
  }

  // 合并纯类名包装
  for (const element of classOnlyRoots) {
    if (!findAncestorIn(element.parentElement, classOnlyRoots)) roots.add(element);
  }
  return roots;
}

function collectNavigationAndExclusions(
  document: Document,
  inferredNavigation: Iterable<Element>,
  exclusionSelector: string,
): ScopeRegion[] {
  const regions: ScopeRegion[] = [];
  for (const element of document.querySelectorAll(`${exclusionSelector}, ${navigationSelector}`)) {
    if (element.matches(exclusionSelector)) {
      if (!element.parentElement?.closest(exclusionSelector)) {
        regions.push({ element, kind: 'excluded' });
      }
    } else if (!element.closest(exclusionSelector) && !element.parentElement?.closest(navigationSelector)) {
      regions.push({ element, kind: 'navigation' });
    }
  }
  for (const element of inferredNavigation) {
    if (!element.closest(exclusionSelector)) regions.push({ element, kind: 'navigation' });
  }
  return regions;
}

export type DomDisplayInspection =
  | { kind: 'bilingual' | 'translationOnly' | 'empty' }
  | { kind: 'excluded'; reason: 'excludedByRule' | 'notVisible'; rule?: string };

function hasVisibleText(element: Element, isVisible: (element: Element) => boolean, exclusionSelector: string): boolean {
  const stack: Node[] = [element];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.nodeType === Node.TEXT_NODE) {
      if (/[\p{L}\p{N}]/u.test(node.nodeValue ?? '')) return true;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const child = node as Element;
      if (child.matches(exclusionSelector) || !isVisible(child)) continue;
      for (let index = child.childNodes.length - 1; index >= 0; index--) {
        stack.push(child.childNodes[index]!);
      }
    }
  }
  return false;
}

// 站点规则
function findSiteDomRule(document: Document): SiteDomRule | undefined {
  const hostname = document.location?.hostname.toLowerCase().replace(/\.$/u, '');
  if (!hostname) return undefined;

  // 忽略未配置域名的条目
  const rule = siteDomRules.find(entry => Array.isArray(entry?.domains) && entry.domains.some(domain =>
    hostname === domain || hostname.endsWith(`.${domain}`)));
  if (!rule) return undefined;

  const override = rule.hosts?.[hostname];
  return { ...rule, ...override };
}

export function getSitePageDisplayMode(document: Document) {
  const mode = findSiteDomRule(document)?.page?.displayMode;
  return isDisplayMode(mode) ? mode : undefined;
}

function validSiteSelectors(document: Document, selectors: readonly string[] = []): string[] {
  return selectors.filter(selector => {
    try {
      document.documentElement?.matches(selector);
      return !!selector.trim();
    } catch {
      return false;
    }
  });
}

function siteParagraphFinder(document: Document, selectors?: readonly string[]) {
  const selector = validSiteSelectors(document, selectors).join(', ');
  return (element: Element) => selector ? element.closest(selector) : null;
}

export function detectDomDisplay(document: Document) {
  const isVisible = createVisibilityCheck(document);
  const rule = findSiteDomRule(document);
  const onlySiteParagraphs = !!rule?.page;
  const siteParagraphFor = siteParagraphFinder(document, rule?.page?.includeSelectors ?? rule?.paragraphSelectors);
  const exclusionRules = [...domExclusionRules, ...validSiteSelectors(document, rule?.exclude)];
  const exclusionSelector = exclusionRules.join(', ');
  const isExcluded = (element: Element) => element.matches(exclusionSelector);
  const nonVisibilityExclusions = exclusionRules.filter(rule => rule !== '[hidden]').join(', ');
  const visibleNow = createVisibilityCheck(document, false);

  function hiddenRootFor(element: Element): Element | undefined {
    if (element.closest(nonVisibilityExclusions)) return;
    let root: Element | undefined;
    for (let parent: Element | null = element; parent; parent = parent.parentElement) {
      if (parent.hasAttribute('hidden') || !isVisibleContentStyle(document.defaultView?.getComputedStyle(parent))) root = parent;
    }
    return root;
  }
  const siteNavigationSelector = validSiteSelectors(document, rule?.navigationSelectors).join(', ');
  const isSiteNavigation = (element: Element) => !!siteNavigationSelector && !!element.closest(siteNavigationSelector);
  const siteNavigation = new Set(siteNavigationSelector ? [...document.querySelectorAll(siteNavigationSelector)]
    .filter(element => !element.closest(exclusionSelector) && isVisible(element)) : []);

  const knownNavigation = new Set([
    ...siteNavigation,
    ...findPageHeaderNavigation(document, isVisible, exclusionSelector),
    ...findLayoutTableNavigation(document, isVisible),
  ]);
  const inferredNavigation = [
    ...knownNavigation,
    ...findLinkEntryGroups(document, isVisible, exclusionSelector,
      new Set([...knownNavigation, ...document.querySelectorAll(navigationSelector)])),
  ];
  const regions = new Map<Element, ScopeRegion>();
  const navigation = new Set<Element>();
  for (const region of collectNavigationAndExclusions(document, inferredNavigation, exclusionSelector)) {
    const { element, kind } = region;
    if (kind === 'navigation') {
      if (!isVisible(element) || (siteNavigation.size && findAncestorIn(element.parentElement, siteNavigation))) continue;
      navigation.add(element);
    }
    regions.set(element, region);
  }
  const detectedMenus = new Set(navigation);
  for (const element of findControlRoots(document, element => !element.closest(exclusionSelector) && isVisible(element))) {
    navigation.add(element);
    regions.set(element, { element, kind: 'navigation' });
  }
  function displayFor(element: Element): 'translationOnly' | 'bilingual' {
    return findAncestorIn(element, navigation) ? 'translationOnly' : 'bilingual';
  }

  const menuSelector = [navigationSelector, 'menu', '[role="tree"]', siteNavigationSelector]
    .filter(Boolean).join(', ');
  const menuItemSelector = `a[href], summary, ${semanticControlSelector}, [role="treeitem"]`;
  const linkedMenus = new WeakSet<Element>();
  const pendingPanels = new Map<string, Element>();

  function isMenuPanel(panel: Element, trigger: Element): boolean {
    return panel !== document.body && panel !== document.documentElement && !panel.closest(exclusionSelector)
      && !panel.matches('main, [role="main"], [role="tabpanel"]')
      && (panel.matches(menuSelector) || trigger.matches('[aria-haspopup="menu"], [aria-haspopup="true"]')
        || !!trigger.closest(`${menuSelector}, ${pageHeaderSelector}`) || !!findAncestorIn(trigger, detectedMenus));
  }

  function findCollapsedDisclosure(target: Element): Element | null {
    const trigger = target.closest('button[aria-expanded="false"], [role="button"][aria-expanded="false"]');
    return trigger && !trigger.matches('[role="tab"]') && !trigger.closest(exclusionSelector) ? trigger : null;
  }

  function findOpenedDisclosure(trigger: Element): Element | undefined {
    if (!trigger.isConnected || trigger.getAttribute('aria-expanded') !== 'true') return;
    const ids = trigger.getAttribute('aria-controls')?.match(/\S+/g);
    if (ids?.length !== 1) return;
    const panel = document.getElementById(ids[0]!);
    if (!panel || panel === trigger || panel.contains(trigger) || panel.closest(exclusionSelector)) return;

    const item = trigger.closest('li');
    const nestedList = !!item && panel.parentElement === item && panel.matches('ul, ol');
    if (!nestedList && !isMenuPanel(panel, trigger)) return;
    if (!createVisibilityCheck(document, false)(panel)) return;
    linkedMenus.add(panel);
    return panel;
  }

  function findMenuFromTrigger(target: Element, from?: EventTarget | null): Element[] {
    const trigger = target.closest('[aria-controls], [popovertarget]');
    if (!trigger || trigger.matches('[role="tab"]') || trigger.closest(exclusionSelector)
      || (from instanceof Node && trigger.contains(from))) return [];

    const panels = new Set<Element>();
    for (const id of trigger.getAttribute('aria-controls')?.match(/\S+/g) ?? []) {
      const panel = document.getElementById(id);
      if (panel && isMenuPanel(panel, trigger)) panels.add(panel);
    }
    const popoverId = trigger.getAttribute('popovertarget');
    const popover = popoverId && document.getElementById(popoverId);
    if (popover && popover.matches('[popover]:not(main, [role="main"], [role="tabpanel"], [role="dialog"], [role="alertdialog"], [role="tooltip"])')
      && popover !== document.body && popover !== document.documentElement && !popover.closest(exclusionSelector)) {
      panels.add(popover);
    }
    for (const panel of panels) linkedMenus.add(panel);
    return [...panels];
  }

  function menuRootsFor(element: Element, includeDescendants: boolean): Element[] {
    if (element.closest(exclusionSelector)) return [];
    const controls = element.closest('[aria-controls]');
    const panels: Element[] = [];
    if (includeDescendants) {
      if (controls && !controls.matches('[role="tab"]')) {
        for (const id of controls.getAttribute('aria-controls')?.match(/\S+/g) ?? []) {
          pendingPanels.set(id, controls);
        }
      }
      for (const [id, trigger] of pendingPanels) {
        if (!trigger.isConnected || !trigger.getAttribute('aria-controls')?.split(/\s+/).includes(id)) {
          pendingPanels.delete(id);
          continue;
        }
        const panel = document.getElementById(id);
        if (!panel) continue;
        pendingPanels.delete(id);
        if (!isMenuPanel(panel, trigger)) continue;
        linkedMenus.add(panel);
        panels.push(panel);
      }
    }
    for (let parent: Element | null = element; parent; parent = parent.parentElement) {
      if (linkedMenus.has(parent)) return [...panels, parent];
    }
    const menu = element.closest(menuSelector) ?? findAncestorIn(element, detectedMenus);
    if (menu) return [...panels, menu];
    if (includeDescendants && element !== document.body && element !== document.documentElement) {
      panels.push(...[...element.querySelectorAll(menuSelector)].filter(panel => !panel.closest(exclusionSelector)));
    }
    return panels;
  }

  function forMenu(root: Element) {
    const visible = createVisibilityCheck(document, false);
    return {
      isBoundary: (element: Element) => element === root || navigation.has(element) || element.matches(menuItemSelector),
      onlySiteParagraphs,
      isSiteNavigation,
      isExcluded,
      siteParagraphFor: onlySiteParagraphs ? siteParagraphFor : (_element: Element) => null,
      canScan: (element: Element) => !element.closest(exclusionSelector) && visible(element),
      displayFor: () => 'translationOnly' as const,
      isNavigation: (_element: Element) => true,
    };
  }

  function forRevealed(root: Element) {
    const visible = createVisibilityCheck(document, false);
    const canScan = (element: Element) => !element.closest(exclusionSelector) && visible(element);
    if (!canScan(root)) return;

    const visibleDuringScan = createVisibilityCheck(document);
    const inferred = new Set(findLinkEntryGroups(root, visibleDuringScan, exclusionSelector, navigation));
    const controls = findControlRoots(root, element => !element.closest(exclusionSelector) && visibleDuringScan(element));
    const isNavigationRoot = (element: Element) => detectedMenus.has(element) || linkedMenus.has(element)
      || inferred.has(element) || element.matches(menuSelector);
    function isNavigation(element: Element): boolean {
      for (let parent: Element | null = element; parent; parent = parent.parentElement) {
        if (isNavigationRoot(parent)) return true;
      }
      return false;
    }

    return {
      canScan,
      isExcluded,
      onlySiteParagraphs,
      isSiteNavigation,
      siteParagraphFor,
      isNavigation,
      isBoundary: (element: Element) => element === root || isNavigationRoot(element) || navigation.has(element) || controls.has(element)
        || (element.matches(menuItemSelector) && isNavigation(element)),
      displayFor: (element: Element) => isNavigation(element) || findAncestorIn(element, controls)
        || findAncestorIn(element, navigation) ? 'translationOnly' as const : 'bilingual' as const,
    };
  }

  return {
    regions: [...regions.values()],
    onlySiteParagraphs,
    isSiteNavigation,
    siteParagraphFor,
    navigation,
    isNavigation: (element: Element) => !!findAncestorIn(element, detectedMenus),
    isBoundary: (element: Element) => navigation.has(element),
    findMenuFromTrigger,
    findCollapsedDisclosure,
    findOpenedDisclosure,
    menuRootsFor,
    forMenu,
    forRevealed,
    isExcluded,
    hiddenRootFor,
    canScanNow: (element: Element) => !element.closest(exclusionSelector) && visibleNow(element),
    canScan(element: Element): boolean {
      return !(element === document.body ? element.closest(exclusionSelector) : isExcluded(element))
        && isVisible(element);
    },
    displayFor,
    inspect(element: Element): DomDisplayInspection {
      const excluded = element.closest(exclusionSelector);
      if (excluded) {
        return { kind: 'excluded', reason: 'excludedByRule', rule: exclusionRules.find(rule => excluded.matches(rule)) };
      }
      if (!isVisible(element)) return { kind: 'excluded', reason: 'notVisible' };
      if (!hasVisibleText(element, isVisible, exclusionSelector)) return { kind: 'empty' };
      return { kind: displayFor(element) };
    },
  };
}

export { navigationSelector, semanticControlSelector };

export function findSiteParagraph(element: Element): Element | null {
  const document = element.ownerDocument;
  return siteParagraphFinder(document, findSiteDomRule(document)?.paragraphSelectors)(element);
}

function findParagraphRegionRoot(element: Element): Element | undefined {
  const document = element.ownerDocument;
  const boundary = element.closest(mainContentSelector) ?? document.body;
  const selector = `${entryGroupSelector}, ${interactiveControlSelector}, ${buttonClassSelector}`;
  let root: Element | undefined;
  let candidate = element.closest(selector);
  // 限定祖先和遍历规模
  for (let depth = 0; candidate && candidate !== boundary && boundary?.contains(candidate) && depth < 5; depth++) {
    const walker = document.createTreeWalker(candidate, NodeFilter.SHOW_ELEMENT);
    let visited = 0;
    while (visited < 160 && walker.nextNode()) visited++;
    if (visited === 160) break;
    root = candidate;
    candidate = candidate.parentElement?.closest(selector) ?? null;
  }
  return root;
}

// 点译判断入口
export function isExcludedForParagraph(element: Element, siteParagraph = false): boolean {
  const document = element.ownerDocument;
  const rule = findSiteDomRule(document);
  const exclusionSelector = [...domExclusionRules, readonlyContentSelector, ...validSiteSelectors(document, rule?.exclude)].join(', ');
  const menuSelector = [navigationSelector, ...validSiteSelectors(document, rule?.navigationSelectors)].join(', ');
  if (element.closest(`${exclusionSelector}, ${menuSelector}, ${semanticControlSelector}`)) return true;
  if (siteParagraph) return false;

  const root = findParagraphRegionRoot(element);
  if (!root) return false;
  const isVisible = createVisibilityCheck(document);
  const controls = findControlRoots(root, candidate => !candidate.closest(exclusionSelector) && isVisible(candidate));
  if (findAncestorIn(element, controls)) return true;

  const knownNavigation = new Set(root.querySelectorAll(menuSelector));
  return findLinkEntryGroups(root, isVisible, exclusionSelector, knownNavigation).some(group => group.contains(element));
}
