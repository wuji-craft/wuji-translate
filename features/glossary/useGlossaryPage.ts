/**
 * 术语维护
 */
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { browser } from 'wxt/browser';
import { GLOSSARY_TERM_LIMIT, type GlossaryAction, type GlossaryLibrary, type GlossaryRequest, type GlossaryResult, type GlossaryTerm } from '../../shared/glossary';
import { showToast } from '../../utils/toast';
import { isTranslationLanguage } from '../../shared/languages';

type LibraryView = GlossaryLibrary & { readonly: boolean };

async function send(operation: GlossaryAction): Promise<GlossaryResult> {
  try {
    const result: GlossaryResult | undefined = await browser.runtime.sendMessage({ type: 'glossary', ...operation } satisfies GlossaryRequest);
    return result ?? { ok: false, error: 'storage' };
  } catch {
    return { ok: false, error: 'storage' };
  }
}

export function useGlossaryPage(t: (key: string) => string) {
  const libraries = ref<LibraryView[]>([]);
  const detailTerms = ref<GlossaryTerm[]>([]);
  const loading = ref(true);
  const loadError = ref('');
  const busy = ref(false);
  const deleteError = ref('');
  let loadId = 0;
  const name = (library: GlossaryLibrary) => library.nameKey ? t(library.nameKey) : library.name;
  const description = (library: GlossaryLibrary) => library.descriptionKey ? t(library.descriptionKey) : library.description;
  const activeId = ref<string | null>(null);
  const active = computed(() => libraries.value.find(item => item.id === activeId.value));
  const query = ref(''), status = ref('all'), language = ref('all'), page = ref(1), pageSize = ref('50');
  const list = computed(() => libraries.value.filter(item => `${name(item)} ${description(item)}`.toLowerCase().includes(query.value.trim().toLowerCase()) && (status.value === 'all' || item.enabled === (status.value === 'enabled'))));
  const terms = computed(() => detailTerms.value.filter(item => `${item.source} ${item.target}`.toLowerCase().includes(query.value.trim().toLowerCase()) && (language.value === 'all' || item.targetLanguage === language.value)));
  const pages = computed(() => Math.max(1, Math.ceil(terms.value.length / Number(pageSize.value))));
  const visibleTerms = computed(() => terms.value.slice((page.value - 1) * Number(pageSize.value), page.value * Number(pageSize.value)));
  watch([query, language, pageSize], () => { page.value = 1; });
  watch(pages, value => { page.value = Math.min(page.value, value); });
  function apply(result: Extract<GlossaryResult, { ok: true }>) {
    libraries.value = result.libraries.map(library => ({ ...library, readonly: library.type === 'builtin' }));
    if (result.detail && result.detail.libraryId === activeId.value) detailTerms.value = result.detail.terms;
  }
  async function load() {
    const requestId = ++loadId;
    const libraryId = activeId.value;
    loading.value = true;
    loadError.value = '';
    const result = await send(libraryId ? { action: 'terms', libraryId } : { action: 'list' });
    if (requestId !== loadId) return;
    if (result.ok) apply(result);
    else loadError.value = t('glLoadFailed');
    loading.value = false;
  }
  function open(id: string | null) {
    if (busy.value) return;
    activeId.value = id;
    detailTerms.value = [];
    query.value = '';
    language.value = 'all';
    page.value = 1;
    void load();
  }
  onMounted(load);
  const editor = reactive({ kind: null as 'library' | 'term' | null, id: '', libraryId: '', name: '', description: '', scope: 'all', domains: '', enabled: true, source: '', target: '', language: 'zh-CN', error: '' });
  const pending = ref<{ kind: 'library' | 'term'; id: string; libraryId: string; name: string } | null>(null);
  function editLibrary(library?: LibraryView) {
    if (loading.value || loadError.value || busy.value || library?.readonly) return;
    Object.assign(editor, { kind: 'library', id: library?.id ?? '', name: library ? name(library) : '', description: library ? description(library) : '', scope: !library || library.domains.includes('*') ? 'all' : 'specified', domains: library && !library.domains.includes('*') ? library.domains.join('\n') : '', enabled: library?.enabled ?? true, error: '' });
  }
  function editTerm(item?: GlossaryTerm) {
    if (!active.value || active.value.readonly || loading.value || loadError.value || busy.value) return;
    if (!item && termLimitReached.value) return;
    Object.assign(editor, { kind: 'term', id: item?.id ?? '', libraryId: active.value.id, source: item?.source ?? '', target: item?.target ?? '', language: item?.targetLanguage ?? 'zh-CN', error: '' });
  }
  const termLimitReached = computed(() => (active.value?.termCount ?? 0) >= GLOSSARY_TERM_LIMIT);
  async function mutate(operation: GlossaryAction) {
    busy.value = true;
    try {
      const result = await send(operation);
      if (result.ok) apply(result);
      return result;
    } finally {
      busy.value = false;
    }
  }
  async function save() {
    if (busy.value) return;
    editor.error = '';
    let operation: GlossaryAction;
    if (editor.kind === 'library') {
      const name = editor.name.trim();
      if (!name) { editor.error = t('glNameRequired'); return; }
      const domains = editor.scope === 'all' ? ['*'] : [...new Set(editor.domains.split(/\r?\n/).map(item => item.trim().toLowerCase()).filter(Boolean))];
      if (!domains.length) { editor.error = t('glDomainRequired'); return; }
      if (editor.scope !== 'all' && domains.some(domain => domain.length > 253 || !domain.includes('.') || !domain.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))) {
        editor.error = t('glDomainInvalid');
        return;
      }
      operation = { action: 'save-library', ...(editor.id ? { libraryId: editor.id } : {}), library: { name, description: editor.description.trim(), enabled: editor.enabled, domains } };
    } else if (editor.kind === 'term') {
      const source = editor.source.trim(), target = editor.target.trim();
      if (!source || !target || !isTranslationLanguage(editor.language)) { editor.error = t('glTermRequired'); return; }
      operation = { action: 'save-term', libraryId: editor.libraryId, ...(editor.id ? { termId: editor.id } : {}), term: { source, target, targetLanguage: editor.language } };
    } else return;

    const result = await mutate(operation);
    if (!result.ok) {
      const errorKey = { duplicate: 'glDuplicate', limit: 'glTermLimitReached' } as const;
      editor.error = t(result.error === 'duplicate' || result.error === 'limit' ? errorKey[result.error] : 'glPersistFailed');
      return;
    }
    if (operation.action === 'save-term' && !operation.termId) {
      query.value = '';
      language.value = 'all';
      page.value = 1;
    }
    editor.kind = null;
    showToast(t('glSaved'));
  }
  async function setEnabled(library: LibraryView, enabled: boolean) {
    if (busy.value || loading.value || library.enabled === enabled) return;
    const result = await mutate({ action: 'set-enabled', libraryId: library.id, enabled });
    showToast(t(result.ok ? 'glSaved' : 'glPersistFailed'));
  }
  function requestDelete(library: LibraryView, item?: GlossaryTerm) {
    if (library.readonly || busy.value) return;
    deleteError.value = '';
    pending.value = { kind: item ? 'term' : 'library', id: item?.id ?? library.id, libraryId: library.id, name: item?.source ?? name(library) };
  }
  async function remove() {
    const request = pending.value;
    if (!request || busy.value) return;
    deleteError.value = '';
    const result = await mutate(request.kind === 'library'
      ? { action: 'remove-library', libraryId: request.libraryId }
      : { action: 'remove-term', libraryId: request.libraryId, termId: request.id });
    if (!result.ok) {
      deleteError.value = t('glDeleteFailed');
      return;
    }
    if (request.kind === 'library' && activeId.value === request.libraryId) open(null);
    pending.value = null;
    showToast(t('glDeleted'));
  }
  return reactive({ name, description, active, open, load, loading, loadError, busy, query, status, language, page, pageSize, list, terms, visibleTerms, pages, editor, editLibrary, editTerm, save, setEnabled, pending, requestDelete, remove, deleteError, termLimitReached });
}
export type GlossaryPageModel = ReturnType<typeof useGlossaryPage>;
