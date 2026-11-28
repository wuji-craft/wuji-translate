import { BookText, Database, Globe, Keyboard, TextCursorInput } from '@lucide/vue';

export const pages = [
  {
    id: 'sites', icon: Globe,
    titleKey: 'optionsSitesTitle',
    descriptionKey: 'optionsSitesDescription',
    sectionKey: 'optionsSitesSection',
    typeKey: 'optionsSitesType',
    emptyTitleKey: 'optionsSitesEmptyTitle',
    emptyDescriptionKey: 'optionsSitesEmptyDescription',
  },
  {
    id: 'glossary', icon: BookText,
    titleKey: 'optionsGlossaryTitle',
    descriptionKey: 'optionsGlossaryDescription',
    sectionKey: 'optionsGlossarySection',
    typeKey: 'optionsGlossaryType',
    emptyTitleKey: 'optionsGlossaryEmptyTitle',
    emptyDescriptionKey: 'optionsGlossaryEmptyDescription',
  },
  {
    id: 'shortcuts', icon: Keyboard,
    titleKey: 'optionsShortcutsTitle',
    descriptionKey: 'optionsShortcutsDescription',
    sectionKey: 'optionsShortcutsSection',
    typeKey: 'optionsShortcutsType',
    emptyTitleKey: 'optionsShortcutsEmptyTitle',
    emptyDescriptionKey: 'optionsShortcutsEmptyDescription',
  },
  {
    id: 'input', icon: TextCursorInput,
    titleKey: 'optionsInputTitle',
    descriptionKey: 'optionsInputDescription',
    sectionKey: 'optionsInputSection',
    typeKey: 'optionsInputType',
    emptyTitleKey: 'optionsInputEmptyTitle',
    emptyDescriptionKey: 'optionsInputEmptyDescription',
  },
  {
    id: 'cache', icon: Database,
    titleKey: 'optionsCacheTitle',
    descriptionKey: 'optionsCacheDescription',
    sectionKey: 'optionsCacheSection',
    typeKey: 'optionsCacheType',
    emptyTitleKey: 'optionsCacheEmptyTitle',
    emptyDescriptionKey: 'optionsCacheEmptyDescription',
  }
] as const;

export type OptionsPageId = typeof pages[number]['id'];

export function resolveOptionsPage(hash: string) {
  return pages.find(page => page.id === hash.slice(1)) ?? pages[0];
}
